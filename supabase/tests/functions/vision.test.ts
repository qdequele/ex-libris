import { describe, expect, it } from 'vitest';
import { FixtureVision } from '../../functions/_shared/vision/fixture.ts';
import { createVisionProvider } from '../../functions/_shared/vision/index.ts';
import {
  OpenAiCompatibleVision,
  extractJson,
  parseVisionAnswer,
  toBase64,
  WHOLE_PHOTO_MAX_OUTPUT_TOKENS,
} from '../../functions/_shared/vision/openai-compatible.ts';
import { VisionError } from '../../functions/_shared/vision/types.ts';
import { jsonResponse, mockFetch } from './mock-fetch.ts';

const BASE = 'https://gateway.test/v1';
const IMAGE = {
  bytes: new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]),
  mimeType: 'image/jpeg' as const,
  kind: 'shelf' as const,
  label: 'tile-0',
};
const BOOKS = {
  books: [
    {
      title: 'Germinal',
      author: 'Émile Zola',
      confidence: 0.9,
      bbox: [0.1, 0.1, 0.05, 0.6],
      notes: null,
    },
  ],
};

function completion(content: string, usage = { prompt_tokens: 1000, completion_tokens: 50 }) {
  return jsonResponse({ choices: [{ message: { role: 'assistant', content } }], usage });
}

function client(
  fetchFn: typeof fetch,
  extra: Partial<ConstructorParameters<typeof OpenAiCompatibleVision>[0]> = {},
) {
  return new OpenAiCompatibleVision({
    baseUrl: `${BASE}/`,
    apiKey: 'test-key',
    model: 'primary/model',
    fallbackModel: 'fallback/model',
    fetch: fetchFn,
    sleep: async () => {},
    ...extra,
  });
}

describe('answer parsing', () => {
  it('reads plain, fenced and wrapped JSON', () => {
    expect(extractJson('{"books":[]}')).toEqual({ books: [] });
    expect(extractJson('```json\n{"books":[]}\n```')).toEqual({ books: [] });
    expect(extractJson('Here you go: {"books": []} Hope it helps')).toEqual({ books: [] });
    expect(() => extractJson('no json')).toThrow();
  });

  it('accepts a bare array and rejects other shapes', () => {
    expect(parseVisionAnswer('[{"title":"A"}]').books[0]?.title).toBe('A');
    expect(() => parseVisionAnswer('{"result":"none"}')).toThrow(/schema/);
  });

  it('encodes base64', () => {
    expect(toBase64(new TextEncoder().encode('hello'))).toBe('aGVsbG8=');
    expect(toBase64(new Uint8Array(100_000)).length).toBe(133_336);
  });
});

describe('OpenAiCompatibleVision', () => {
  it('sends the image inline and parses a valid answer', async () => {
    const mock = mockFetch([
      {
        method: 'POST',
        url: /\/v1\/chat\/completions$/,
        respond: () => completion(JSON.stringify(BOOKS)),
      },
    ]);
    const result = await client(mock.fetch).analyze(IMAGE);
    expect(result).toMatchObject({
      model: 'primary/model',
      fallbackUsed: false,
      calls: 1,
      usage: { inputTokens: 1000, outputTokens: 50 },
    });
    expect(result.output.books[0]?.title).toBe('Germinal');
    const call = mock.calls[0]!;
    expect(call.url).toBe(`${BASE}/chat/completions`);
    expect(call.headers.get('Authorization')).toBe('Bearer test-key');
    const body = call.body as {
      model: string;
      max_completion_tokens: number;
      messages: { content: unknown }[];
    };
    expect(body.model).toBe('primary/model');
    expect(body.max_completion_tokens).toBeGreaterThan(0);
    const parts = body.messages[1]!.content as { type: string; image_url?: { url: string } }[];
    expect(parts[1]!.image_url!.url).toBe(`data:image/jpeg;base64,${toBase64(IMAGE.bytes)}`);
  });

  it('lets a whole photo answer at length, with its text lines in the prompt', async () => {
    const mock = mockFetch([
      {
        method: 'POST',
        url: /\/v1\/chat\/completions$/,
        respond: () => completion(JSON.stringify(BOOKS)),
      },
    ]);
    await client(mock.fetch).analyze({ ...IMAGE, tile: null });
    await client(mock.fetch).analyze({
      ...IMAGE,
      tile: null,
      wholePhoto: true,
      ocr: [{ text: 'GERMINAL', confidence: 1, box: [0.1, 0.1, 0.05, 0.6] }],
    });
    const [tileBody, wholeBody] = mock.calls.map(
      (call) =>
        call.body as {
          max_completion_tokens: number;
          messages: { content: { type: string; text?: string }[] }[];
        },
    );
    expect(tileBody!.max_completion_tokens).toBe(4096);
    expect(wholeBody!.max_completion_tokens).toBe(WHOLE_PHOTO_MAX_OUTPUT_TOKENS);
    const prompt = wholeBody!.messages[1]!.content[0]!.text!;
    expect(prompt).toContain('a whole photo of a bookshelf');
    expect(prompt).toContain('"text":"GERMINAL"');
  });

  it('accepts an answer in a code fence', async () => {
    const mock = mockFetch([
      {
        method: 'POST',
        url: /chat\/completions/,
        respond: () => completion('```json\n' + JSON.stringify(BOOKS) + '\n```'),
      },
    ]);
    expect((await client(mock.fetch).analyze(IMAGE)).output.books).toHaveLength(1);
  });

  it('retries an invalid answer, then falls back to the other model', async () => {
    const mock = mockFetch([
      {
        method: 'POST',
        url: /chat\/completions/,
        respond: ({ body }) =>
          (body as { model: string }).model === 'fallback/model'
            ? completion(JSON.stringify(BOOKS), { prompt_tokens: 900, completion_tokens: 40 })
            : completion('I cannot read this shelf.'),
      },
    ]);
    const result = await client(mock.fetch).analyze(IMAGE);
    expect(mock.calls.map((c) => (c.body as { model: string }).model)).toEqual([
      'primary/model',
      'primary/model',
      'fallback/model',
    ]);
    expect(result).toMatchObject({
      model: 'fallback/model',
      fallbackUsed: true,
      calls: 3,
      modelsTried: ['primary/model', 'fallback/model'],
      // Tokens of the failed answers count too.
      usage: { inputTokens: 2900, outputTokens: 140 },
    });
  });

  it('skips the retry on a non-retryable HTTP error', async () => {
    const mock = mockFetch([
      {
        method: 'POST',
        url: /chat\/completions/,
        respond: ({ body }) =>
          (body as { model: string }).model === 'primary/model'
            ? jsonResponse({ error: { message: 'unknown model' } }, 400)
            : completion(JSON.stringify(BOOKS)),
      },
    ]);
    const result = await client(mock.fetch).analyze(IMAGE);
    expect(result.calls).toBe(2);
    expect(result.model).toBe('fallback/model');
  });

  it('fails with a VisionError after a timeout on every attempt', async () => {
    const hanging = (async (_url: string, init: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      })) as unknown as typeof fetch;
    const error = await client(hanging, { timeoutMs: 20 })
      .analyze(IMAGE)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(VisionError);
    expect((error as VisionError).message).toMatch(/timed out after 20 ms/);
    expect((error as VisionError).calls).toBe(3);
  });

  it('retries a 5xx once on the same model', async () => {
    let calls = 0;
    const mock = mockFetch([
      {
        method: 'POST',
        url: /chat\/completions/,
        respond: () =>
          ++calls === 1 ? new Response('busy', { status: 503 }) : completion(JSON.stringify(BOOKS)),
      },
    ]);
    const result = await client(mock.fetch).analyze(IMAGE);
    expect(result).toMatchObject({ model: 'primary/model', fallbackUsed: false, calls: 2 });
  });
});

describe('createVisionProvider', () => {
  it('builds the fixture provider without a key', () => {
    expect(
      createVisionProvider((n) => (n === 'VISION_PROVIDER' ? 'fixture' : undefined), fetch).name,
    ).toBe('fixture');
  });

  it('requires a key for the real provider', () => {
    expect(() => createVisionProvider(() => undefined, fetch)).toThrow(/VISION_API_KEY/);
    expect(
      createVisionProvider((n) => (n === 'VISION_API_KEY' ? 'k' : undefined), fetch).name,
    ).toBe('openai-compatible');
  });
});

describe('FixtureVision', () => {
  it('returns the books of a tile in tile coordinates', async () => {
    const vision = new FixtureVision();
    const whole = await vision.analyze({ ...IMAGE, tile: null });
    const left = await vision.analyze({ ...IMAGE, tile: { x: 0, y: 0, width: 0.4, height: 0.5 } });
    expect(left.output.books.length).toBeGreaterThan(0);
    expect(left.output.books.length).toBeLessThan(whole.output.books.length);
    for (const book of left.output.books) {
      const [x = 0, , width = 0] = book.bbox ?? [];
      expect(x + width).toBeLessThanOrEqual(1.0001);
    }
  });
});
