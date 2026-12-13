import { classifyMatch, type CatalogueHit } from '@exlibris/shared';
import { describe, expect, it, vi } from 'vitest';
import type { CatalogueSearch } from '../../functions/_shared/scan/pipeline.ts';
import {
  gatewayChat,
  resolveMatches,
  resolveModelFromEnv,
  type ChatPrompt,
  type ResolveBook,
  type ResolveUsage,
} from '../../functions/_shared/scan/resolve.ts';

const hit = (id: string, title: string, authors: string[]): CatalogueHit => ({
  id,
  title,
  subtitle: null,
  authors,
  cover_id: null,
  first_publish_year: 2000,
  editions_count: 3,
  _rankingScore: 0.8,
});

const books: ResolveBook[] = [
  { title: 'Germinal', author: 'Émile Zola', bbox: null },
  { title: 'Le Fléau', author: 'Stephen King', bbox: [0.2, 0.1, 0.05, 0.8] },
  { title: 'Carnets du jardin', author: 'Anne Martin', bbox: null },
  { title: null, author: null, bbox: null },
];

const hits: CatalogueHit[][] = [
  [hit('OL1W', 'Germinal', ['Émile Zola'])],
  [hit('OL2W', 'Le Fléau', ['Albert Camus'])],
  [hit('OL3W', 'Carnets', ['Someone Else'])],
  [],
];

describe('resolveMatches', () => {
  it('asks about the unsettled readable books, searches, and applies the answers', async () => {
    const matches = books.map((book, i) => classifyMatch(book, hits[i]!));
    expect(matches.map((m) => m.status)).toEqual([
      'matched',
      'ambiguous',
      'ambiguous',
      'not_found',
    ]);
    const searched: string[] = [];
    const catalogue: CatalogueSearch = {
      search: async (queries) => {
        searched.push(...queries);
        return queries.map(() => [hit('OL9W', 'The Stand', ['Stephen King'])]);
      },
    };
    const prompts: ChatPrompt[] = [];
    const chat = vi.fn(async (prompt: ChatPrompt, stage: 'queries' | 'choose') => {
      prompts.push(prompt);
      return stage === 'queries'
        ? '{"books":[{"book":1,"queries":["The Stand King"]}]}'
        : '```json\n{"books":[{"book":1,"work":"OL9W","sure":true},{"book":2,"work":null,"sure":false}]}\n```';
    });
    const result = await resolveMatches({
      books,
      hits,
      matches,
      lines: [{ text: 'STEPHEN KING', confidence: 1, box: [0.2, 0.5, 0.05, 0.2] }],
      catalogue,
      chat,
    });
    expect(chat).toHaveBeenCalledTimes(2);
    expect(searched).toEqual(['The Stand King']);
    // Only the two unsettled readable books, with the text near the spine.
    expect(prompts[1]!.user).toContain('Book 2: title "Carnets du jardin"');
    expect(prompts[1]!.user).not.toContain('Germinal');
    expect(prompts[1]!.user).toContain('"STEPHEN KING"');
    expect(result.asked).toBe(2);
    expect(result.matches[0]).toEqual(matches[0]);
    expect(result.matches[1]).toMatchObject({ status: 'matched', workId: 'OL9W' });
    expect(result.matches[2]).toMatchObject({ status: 'not_found', workId: null });
    expect(result.matches[3]).toEqual(matches[3]);
    expect(result.hits[1]!.map((h) => h.id)).toEqual(['OL2W', 'OL9W']);
    // The input hits are not changed.
    expect(hits[1]!.map((h) => h.id)).toEqual(['OL2W']);
  });

  it('asks nothing when every readable book is settled', async () => {
    const chat = vi.fn();
    const result = await resolveMatches({
      books: [books[0]!],
      hits: [hits[0]!],
      matches: [classifyMatch(books[0]!, hits[0]!)],
      lines: [],
      catalogue: { search: async () => [] },
      chat,
    });
    expect(chat).not.toHaveBeenCalled();
    expect(result.asked).toBe(0);
  });
});

describe('gatewayChat', () => {
  it('posts the prompt and adds up the usage', async () => {
    const usage: ResolveUsage = { calls: 0, inputTokens: 0, outputTokens: 0 };
    const fetchFn = vi.fn(async () =>
      Response.json({
        choices: [{ message: { content: '{"books":[]}' } }],
        usage: { prompt_tokens: 120, completion_tokens: 8 },
      }),
    );
    const chat = gatewayChat({ apiKey: 'test-key', model: 'm', fetch: fetchFn, usage });
    expect(await chat({ system: 's', user: 'u' }, 'choose')).toBe('{"books":[]}');
    expect(usage).toEqual({ calls: 1, inputTokens: 120, outputTokens: 8 });
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/chat\/completions$/);
    expect(JSON.parse(init.body as string)).toMatchObject({ model: 'm' });
  });

  it('gives up after a refused request', async () => {
    const usage: ResolveUsage = { calls: 0, inputTokens: 0, outputTokens: 0 };
    const fetchFn = vi.fn(async () => new Response('nope', { status: 401 }));
    const chat = gatewayChat({ apiKey: 'k', model: 'm', fetch: fetchFn, usage });
    await expect(chat({ system: 's', user: 'u' }, 'choose')).rejects.toThrow('HTTP 401');
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
});

describe('resolveModelFromEnv', () => {
  const env =
    (values: Record<string, string>) =>
    (name: string): string | undefined =>
      values[name];

  it('defaults to Opus with the vision key, and can be turned off', () => {
    expect(resolveModelFromEnv(env({ VISION_API_KEY: 'k' }))).toEqual({
      model: 'anthropic/claude-opus-5-5',
      apiKey: 'k',
    });
    expect(resolveModelFromEnv(env({ VISION_API_KEY: 'k', RESOLVE_MODEL: 'off' }))).toBeNull();
    expect(
      resolveModelFromEnv(env({ VISION_PROVIDER: 'fixture', VISION_API_KEY: 'k' })),
    ).toBeNull();
    expect(resolveModelFromEnv(env({}))).toBeNull();
  });
});
