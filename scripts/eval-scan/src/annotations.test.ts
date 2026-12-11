import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadAnnotatedPhotos } from './annotations.ts';

describe('loadAnnotatedPhotos', () => {
  it('pairs photos with their annotation', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'eval-scan-'));
    await writeFile(join(dir, 'salon.jpg'), 'x');
    await writeFile(
      join(dir, 'salon.json'),
      JSON.stringify({ books: [{ title: 'Germinal', author: 'Zola' }] }),
    );
    await writeFile(join(dir, 'orphan.jpg'), 'x');
    const photos = await loadAnnotatedPhotos(dir);
    expect(photos.map((p) => p.name)).toEqual(['salon']);
    expect(photos[0]!.annotation.books[0]!.title).toBe('Germinal');
  });

  it('fails clearly without photos', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'eval-scan-'));
    await expect(loadAnnotatedPhotos(dir)).rejects.toThrow(/No annotated photo/);
    await expect(loadAnnotatedPhotos(join(dir, 'missing'))).rejects.toThrow(/Directory not found/);
  });

  it('rejects an invalid annotation', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'eval-scan-'));
    await writeFile(join(dir, 'a.jpg'), 'x');
    await writeFile(join(dir, 'a.json'), JSON.stringify({ books: [{ author: 'Zola' }] }));
    await expect(loadAnnotatedPhotos(dir)).rejects.toThrow(/a\.json/);
  });
});
