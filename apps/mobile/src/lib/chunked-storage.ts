/**
 * A string key-value store that splits values into chunks, for backends with a small value size
 * limit (expo-secure-store warns above 2048 bytes; a Supabase session is several kilobytes).
 *
 * Layout for a key `k`: `k.n` holds the number of chunks, `k.0` … `k.<n-1>` the chunks.
 * Pure logic over an injected backend, so it can be tested without React Native.
 */

export interface KeyValueBackend {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

export interface AsyncStorageLike {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

/**
 * 600 UTF-16 code units are at most 1800 UTF-8 bytes (a code unit never takes more than 3
 * bytes; a surrogate pair takes 4 for 2 units), safely under the 2048-byte limit.
 */
export const DEFAULT_CHUNK_SIZE = 600;

/** Splits `value` into chunks of at most `size` code units, never inside a surrogate pair. */
export function splitIntoChunks(value: string, size = DEFAULT_CHUNK_SIZE): string[] {
  if (size < 2) throw new Error('Chunk size must be at least 2');
  const chunks: string[] = [];
  let start = 0;
  while (start < value.length) {
    let end = Math.min(start + size, value.length);
    const last = value.charCodeAt(end - 1);
    // A high surrogate at the end of the chunk: keep the pair together in the next chunk.
    if (end < value.length && last >= 0xd800 && last <= 0xdbff) end -= 1;
    chunks.push(value.slice(start, end));
    start = end;
  }
  return chunks;
}

const countKey = (key: string) => `${key}.n`;
const chunkKey = (key: string, index: number) => `${key}.${index}`;

async function readCount(backend: KeyValueBackend, key: string): Promise<number | null> {
  const raw = await backend.getItem(countKey(key));
  if (raw === null) return null;
  const count = Number(raw);
  return Number.isInteger(count) && count >= 0 ? count : null;
}

export function createChunkedStorage(
  backend: KeyValueBackend,
  chunkSize = DEFAULT_CHUNK_SIZE,
): AsyncStorageLike {
  return {
    async getItem(key) {
      const count = await readCount(backend, key);
      if (count === null) return null;
      const chunks = await Promise.all(
        Array.from({ length: count }, (_, index) => backend.getItem(chunkKey(key, index))),
      );
      // A missing chunk means an interrupted write: treat the value as absent.
      if (chunks.some((chunk) => chunk === null)) return null;
      return chunks.join('');
    },

    async setItem(key, value) {
      const previous = (await readCount(backend, key)) ?? 0;
      const chunks = splitIntoChunks(value, chunkSize);
      // Invalidate first: a crash in the middle leaves no half-written value behind.
      await backend.removeItem(countKey(key));
      await Promise.all(chunks.map((chunk, index) => backend.setItem(chunkKey(key, index), chunk)));
      await backend.setItem(countKey(key), String(chunks.length));
      for (let index = chunks.length; index < previous; index++) {
        await backend.removeItem(chunkKey(key, index));
      }
    },

    async removeItem(key) {
      const count = (await readCount(backend, key)) ?? 0;
      await backend.removeItem(countKey(key));
      await Promise.all(
        Array.from({ length: count }, (_, index) => backend.removeItem(chunkKey(key, index))),
      );
    },
  };
}
