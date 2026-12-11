import { describe, expect, it } from 'vitest';

import { createChunkedStorage, splitIntoChunks, type KeyValueBackend } from './chunked-storage';

function memoryBackend(): KeyValueBackend & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: async (key) => data.get(key) ?? null,
    setItem: async (key, value) => {
      data.set(key, value);
    },
    removeItem: async (key) => {
      data.delete(key);
    },
  };
}

describe('splitIntoChunks', () => {
  it('splits into chunks of at most the given size and joins back', () => {
    const value = 'a'.repeat(25);
    const chunks = splitIntoChunks(value, 10);
    expect(chunks.map((chunk) => chunk.length)).toEqual([10, 10, 5]);
    expect(chunks.join('')).toBe(value);
  });

  it('returns no chunk for an empty string', () => {
    expect(splitIntoChunks('', 10)).toEqual([]);
  });

  it('never splits a surrogate pair', () => {
    const value = 'abc😀def'; // the emoji is two UTF-16 code units at index 3 and 4
    const chunks = splitIntoChunks(value, 4);
    expect(chunks[0]).toBe('abc');
    expect(chunks.join('')).toBe(value);
    for (const chunk of chunks) expect(chunk.isWellFormed()).toBe(true);
  });
});

describe('createChunkedStorage', () => {
  it('round-trips a long value', async () => {
    const backend = memoryBackend();
    const storage = createChunkedStorage(backend, 8);
    const value = JSON.stringify({ access_token: 'x'.repeat(50) });
    await storage.setItem('session', value);
    expect(await storage.getItem('session')).toBe(value);
    expect(backend.data.get('session.n')).toBe(String(Math.ceil(value.length / 8)));
  });

  it('returns null for a missing key', async () => {
    expect(await createChunkedStorage(memoryBackend()).getItem('nope')).toBeNull();
  });

  it('removes leftover chunks when a value shrinks', async () => {
    const backend = memoryBackend();
    const storage = createChunkedStorage(backend, 4);
    await storage.setItem('k', 'abcdefghijkl');
    await storage.setItem('k', 'ab');
    expect(await storage.getItem('k')).toBe('ab');
    expect([...backend.data.keys()].sort()).toEqual(['k.0', 'k.n']);
  });

  it('treats a missing chunk as an absent value', async () => {
    const backend = memoryBackend();
    const storage = createChunkedStorage(backend, 4);
    await storage.setItem('k', 'abcdefgh');
    backend.data.delete('k.1');
    expect(await storage.getItem('k')).toBeNull();
  });

  it('removes every chunk', async () => {
    const backend = memoryBackend();
    const storage = createChunkedStorage(backend, 4);
    await storage.setItem('k', 'abcdefgh');
    await storage.removeItem('k');
    expect(backend.data.size).toBe(0);
  });
});
