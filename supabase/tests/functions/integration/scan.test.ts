/**
 * Shelf scan and photo search end to end, with the fixture vision provider
 * (`VISION_PROVIDER=fixture` in supabase/functions/.env) and the local catalogue.
 */
import { randomUUID } from 'node:crypto';
import {
  CommitScanSessionResultSchema,
  FIXTURE_SHELF,
  LibraryDocSchema,
  MyContextSchema,
  PhotoSearchResponseSchema,
  ScanItemSchema,
  ScanPhotoSchema,
  ScanShelfResponseSchema,
  computeTileGrid,
  photoSearchPath,
  scanPhotoPath,
  scanTilePath,
  type ScanItem,
} from '@exlibris/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  callFunction,
  createUser,
  deleteUser,
  meili,
  rest,
  rpc,
  stack,
  type TestUser,
} from './stack.ts';

// A valid 20×10 JPEG: the fixture provider ignores the pixels.
const JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAAKABQBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==',
  'base64',
);

interface Library {
  user: TestUser;
  householdId: string;
}

async function signUp(name: string): Promise<Library> {
  const user = await createUser(name);
  const context = MyContextSchema.parse(await rpc(user, 'get_my_context'));
  return { user, householdId: context.households[0]!.id };
}

async function storage(user: TestUser, method: string, path: string, body?: Buffer) {
  const response = await fetch(`${stack.apiUrl}/storage/v1/object/scans/${path}`, {
    method,
    headers: {
      apikey: stack.anonKey,
      Authorization: `Bearer ${user.accessToken}`,
      ...(body ? { 'Content-Type': 'image/jpeg', 'x-upsert': 'true' } : {}),
    },
    body: body ? new Uint8Array(body) : undefined,
  });
  await response.arrayBuffer();
  return response.status;
}

async function createPhoto(
  library: Library,
  sessionId: string,
  tiled: boolean,
  ocrLines?: unknown[],
): Promise<string> {
  const id = randomUUID();
  const grid = computeTileGrid(4032, 3024);
  const tiles = tiled ? grid.tiles.map((tile) => tile.rect) : [];
  const [row] = await rest<unknown[]>(library.user, 'POST', 'scan_photos', {
    id,
    session_id: sessionId,
    width: tiled ? grid.width : 2400,
    height: tiled ? grid.height : 1800,
    tiles,
    ...(ocrLines ? { ocr_lines: ocrLines } : {}),
  });
  const photo = ScanPhotoSchema.parse(row);
  expect(photo.storage_path).toBe(scanPhotoPath(library.householdId, sessionId, id));
  expect(photo.status).toBe('uploaded');
  expect(await storage(library.user, 'POST', photo.storage_path, JPEG)).toBe(200);
  for (const [index] of tiles.entries()) {
    const path = scanTilePath(library.householdId, sessionId, id, index);
    expect(await storage(library.user, 'POST', path, JPEG)).toBe(200);
  }
  return id;
}

async function waitForPhoto(user: TestUser, photoId: string) {
  for (let i = 0; i < 150; i++) {
    const [row] = await rest<unknown[]>(user, 'GET', `scan_photos?id=eq.${photoId}`);
    const photo = ScanPhotoSchema.parse(row);
    if (photo.status === 'done' || photo.status === 'error') return photo;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`Photo ${photoId} not processed`);
}

async function items(user: TestUser, sessionId: string): Promise<ScanItem[]> {
  const rows = await rest<unknown[]>(
    user,
    'GET',
    `scan_items?session_id=eq.${sessionId}&order=created_at,id`,
  );
  return rows.map((row) => ScanItemSchema.parse(row));
}

let alice: Library;
let bob: Library;
let sessionId: string;
let firstPhoto: string;
let secondPhoto: string;
let ownedEtranger: string;

beforeAll(async () => {
  [alice, bob] = await Promise.all([signUp('Alice'), signUp('Bob')]);
  const copy = await rpc<{ id: string }>(alice.user, 'add_copy', {
    p_title: "L'Étranger",
    p_authors: ['Albert Camus'],
    p_ol_work_id: 'OL1230613W',
    p_household_id: alice.householdId,
    p_location: 'Chambre',
  });
  ownedEtranger = copy.id;
  sessionId = randomUUID();
  await rest(alice.user, 'POST', 'scan_sessions', {
    id: sessionId,
    household_id: alice.householdId,
    location: 'Salon',
  });
});

afterAll(async () => {
  await Promise.all([alice, bob].filter(Boolean).map((library) => deleteUser(library.user)));
});

describe('scan-shelf', () => {
  it('analyses a tiled photo in the background', async () => {
    firstPhoto = await createPhoto(alice, sessionId, true);
    const { status, body } = await callFunction('scan-shelf', alice.user, { photoId: firstPhoto });
    expect(status).toBe(202);
    expect(ScanShelfResponseSchema.parse(body)).toMatchObject({
      outcome: 'started',
      status: 'processing',
    });

    const photo = await waitForPhoto(alice.user, firstPhoto);
    expect(photo).toMatchObject({ status: 'done', error: null, attempts: 1 });

    const found = await items(alice.user, sessionId);
    // Each fixture book once, despite the tile overlaps.
    expect(found).toHaveLength(FIXTURE_SHELF.length);
    for (const book of FIXTURE_SHELF) {
      const item = found.find((i) => i.raw_title === book.title);
      expect(item, `${book.title}`).toBeDefined();
      expect(item!.match_status, `${book.title}`).toBe(book.expected.status);
      if (book.expected.workId)
        expect(item!.proposed_work_id, `${book.title}`).toBe(book.expected.workId);
      expect(item!.bbox).not.toBeNull();
    }
    const unreadable = found.filter((i) => i.unreadable);
    expect(unreadable).toHaveLength(1);
    expect(unreadable[0]).toMatchObject({
      raw_title: null,
      match_status: 'not_found',
      candidates: [],
    });
    const poemes = found.find((i) => i.raw_title === 'Poèmes')!;
    expect(poemes.candidates.length).toBeGreaterThanOrEqual(2);
    // Already in the library.
    expect(found.find((i) => i.proposed_work_id === 'OL1230613W')!.existing_copy_id).toBe(
      ownedEtranger,
    );

    const runs = await rest<
      {
        status: string;
        provider: string;
        tiles_count: number;
        vision_calls: number;
        input_tokens: number;
      }[]
    >(alice.user, 'GET', `scan_photo_runs?photo_id=eq.${firstPhoto}`);
    expect(runs).toEqual([
      expect.objectContaining({
        status: 'done',
        provider: 'fixture',
        tiles_count: photo.tiles.length,
        vision_calls: photo.tiles.length,
      }),
    ]);
    expect(runs[0]!.input_tokens).toBeGreaterThan(0);
  });

  it('analyses a photo sent whole with the text read on the phone, in one call', async () => {
    const wholeSession = randomUUID();
    await rest(alice.user, 'POST', 'scan_sessions', {
      id: wholeSession,
      household_id: alice.householdId,
    });
    const photoId = await createPhoto(alice, wholeSession, false, [
      { text: 'Germinal', confidence: 0.9, box: [0.1, 0.2, 0.02, 0.5] },
    ]);
    const [stored] = await rest<{ ocr_lines: unknown[] }[]>(
      alice.user,
      'GET',
      `scan_photos?id=eq.${photoId}&select=ocr_lines`,
    );
    expect(stored!.ocr_lines).toHaveLength(1);
    const { status } = await callFunction('scan-shelf', alice.user, { photoId });
    expect(status).toBe(202);
    const photo = await waitForPhoto(alice.user, photoId);
    expect(photo).toMatchObject({ status: 'done', error: null });
    expect(await items(alice.user, wholeSession)).toHaveLength(FIXTURE_SHELF.length);
    const runs = await rest<{ tiles_count: number; vision_calls: number }[]>(
      alice.user,
      'GET',
      `scan_photo_runs?photo_id=eq.${photoId}`,
    );
    expect(runs).toEqual([expect.objectContaining({ tiles_count: 0, vision_calls: 1 })]);
  });

  it('is idempotent, and re-runs a done photo only with force', async () => {
    const again = await callFunction('scan-shelf', alice.user, { photoId: firstPhoto });
    expect(again.status).toBe(200);
    expect(ScanShelfResponseSchema.parse(again.body).outcome).toBe('already_done');

    const before = await items(alice.user, sessionId);
    const forced = await callFunction('scan-shelf', alice.user, {
      photoId: firstPhoto,
      force: true,
    });
    expect(forced.status).toBe(202);
    expect((await waitForPhoto(alice.user, firstPhoto)).attempts).toBe(2);
    const after = await items(alice.user, sessionId);
    expect(after).toHaveLength(before.length);
    expect(after.map((i) => i.id)).not.toEqual(before.map((i) => i.id));
  });

  it('flags books already seen on another photo of the session', async () => {
    secondPhoto = await createPhoto(alice, sessionId, false);
    expect((await callFunction('scan-shelf', alice.user, { photoId: secondPhoto })).status).toBe(
      202,
    );
    expect((await waitForPhoto(alice.user, secondPhoto)).status).toBe('done');
    const all = await items(alice.user, sessionId);
    const first = all.filter((i) => i.photo_id === firstPhoto);
    const second = all.filter((i) => i.photo_id === secondPhoto);
    expect(second).toHaveLength(FIXTURE_SHELF.length);
    for (const item of second.filter((i) => !i.unreadable)) {
      const original = first.find((i) => i.id === item.duplicate_of_item_id);
      expect(original, `${item.raw_title}`).toBeDefined();
      expect(original!.raw_title).toBe(item.raw_title);
    }
    expect(first.every((i) => i.duplicate_of_item_id === null)).toBe(true);
    const [session] = await rest<{ status: string }[]>(
      alice.user,
      'GET',
      `scan_sessions?id=eq.${sessionId}`,
    );
    expect(session!.status).toBe('review');
  });

  it('hides the photo from another household', async () => {
    const response = await callFunction('scan-shelf', bob.user, { photoId: firstPhoto });
    expect(response.status).toBe(404);
    expect(response.body).toMatchObject({ error: { code: 'not_found' } });
    const path = scanPhotoPath(alice.householdId, sessionId, firstPhoto);
    expect(await storage(bob.user, 'GET', path)).not.toBe(200);
    expect(await storage(bob.user, 'POST', `${alice.householdId}/intrusion.jpg`, JPEG)).not.toBe(
      200,
    );
    expect(await rest<unknown[]>(bob.user, 'GET', `scan_items?session_id=eq.${sessionId}`)).toEqual(
      [],
    );
  });

  it('rejects an unauthenticated or invalid request', async () => {
    expect((await callFunction('scan-shelf', null, { photoId: firstPhoto })).status).toBe(401);
    const invalid = await callFunction('scan-shelf', alice.user, { photoId: 'nope' });
    expect(invalid.status).toBe(400);
  });
});

describe('commit_scan_session', () => {
  it('creates the copies in one go and is idempotent', async () => {
    // A forgotten book added by hand during the review.
    const [manualRow] = await rest<unknown[]>(alice.user, 'POST', 'scan_items', {
      session_id: sessionId,
      raw_title: 'Le Hussard sur le toit',
      raw_author: 'Jean Giono',
    });
    const manual = ScanItemSchema.parse(manualRow);
    expect(manual).toMatchObject({ source: 'manual', photo_id: null, match_status: null });

    const all = (await items(alice.user, sessionId)).filter((i) => i.photo_id === firstPhoto);
    const byTitle = (title: string) => all.find((i) => i.raw_title === title)!;
    const poemes = byTitle('Poèmes');
    const decisions = [
      { item_id: byTitle('Germinal').id, action: 'accepted' },
      { item_id: byTitle('Candide').id, action: 'accepted', location: 'Bureau' },
      { item_id: poemes.id, action: 'chose_candidate', work_id: poemes.candidates[0]!.work_id },
      { item_id: byTitle('Les Carnets de la rue Pastourelle').id, action: 'saved_custom' },
      {
        item_id: manual.id,
        action: 'chose_candidate',
        work_id: 'OL4321W',
        title: 'Le Hussard sur le toit',
        authors: ['Jean Giono'],
      },
      { item_id: byTitle("L'Étranger").id, action: 'skipped' },
    ];
    const result = CommitScanSessionResultSchema.parse(
      await rpc(alice.user, 'commit_scan_session', {
        p_session_id: sessionId,
        p_location: 'Salon',
        p_decisions: decisions,
      }),
    );
    expect(result).toMatchObject({ added: 4, custom: 1, unreadable: 2, alreadyOwned: 1 });
    // The other books of the first photo (4 decided, L'Étranger owned, 1 unreadable); the
    // duplicates of the second photo count once.
    expect(result.skipped).toBe(FIXTURE_SHELF.length - 6);

    const again = await rpc(alice.user, 'commit_scan_session', {
      p_session_id: sessionId,
      p_decisions: [{ item_id: byTitle('Bel-Ami').id, action: 'accepted' }],
    });
    expect(again).toEqual(result);

    const copies = await rest<
      {
        id: string;
        ol_work_id: string | null;
        location: string | null;
        added_via: string;
        custom_book_id: string | null;
      }[]
    >(
      alice.user,
      'GET',
      `copies?household_id=eq.${alice.householdId}&added_via=eq.scan_shelf&order=created_at`,
    );
    expect(copies).toHaveLength(5);
    expect(copies.find((c) => c.ol_work_id === 'OL118986W')!.location).toBe('Salon');
    expect(copies.find((c) => c.ol_work_id === 'OL100672W')!.location).toBe('Bureau');
    const custom = copies.find((c) => c.custom_book_id !== null)!;
    const [book] = await rest<{ title: string; authors: string[]; source: string }[]>(
      alice.user,
      'GET',
      `custom_books?id=eq.${custom.custom_book_id}`,
    );
    expect(book).toMatchObject({
      title: 'Les Carnets de la rue Pastourelle',
      authors: ['Hélène Vasseur-Marchand'],
      source: 'scan',
    });

    const resolved = await items(alice.user, sessionId);
    expect(resolved.every((i) => i.resolution !== null)).toBe(true);
    expect(resolved.find((i) => i.id === byTitle('Germinal').id)!.copy_id).toBe(
      copies.find((c) => c.ol_work_id === 'OL118986W')!.id,
    );
    const [session] = await rest<{ status: string; completed_at: string | null }[]>(
      alice.user,
      'GET',
      `scan_sessions?id=eq.${sessionId}`,
    );
    expect(session).toMatchObject({ status: 'completed' });

    // The copies reach the library index through the outbox.
    const { status } = await callFunction('sync-library', alice.user, {});
    expect(status).toBe(200);
    const doc = LibraryDocSchema.parse(
      await meili(`/indexes/exlibris_library/documents/${copies[0]!.id}`, stack.meiliBackendKey),
    );
    expect(doc.household_id).toBe(alice.householdId);

    // A closed session is not processed again.
    const closed = await callFunction('scan-shelf', alice.user, {
      photoId: firstPhoto,
      force: true,
    });
    expect(closed.status).toBe(409);
  });

  it('is invisible to another household', async () => {
    await expect(
      rpc(bob.user, 'commit_scan_session', { p_session_id: sessionId, p_decisions: [] }),
    ).rejects.toThrow(/404/);
  });
});

describe('photo-search', () => {
  it('finds the books of an uploaded image and the copies owned', async () => {
    await rpc(alice.user, 'add_copy', {
      p_title: 'Le petit prince',
      p_authors: ['Antoine de Saint-Exupéry'],
      p_ol_work_id: 'OL10263W',
      p_household_id: alice.householdId,
      p_location: 'Chambre des enfants',
    });
    const path = photoSearchPath(alice.householdId, randomUUID());
    expect(await storage(alice.user, 'POST', path, JPEG)).toBe(200);
    const { status, body } = await callFunction('photo-search', alice.user, { path });
    expect(status).toBe(200);
    const result = PhotoSearchResponseSchema.parse(body);
    const prince = result.books.find((b) => b.title === 'Le Petit Prince')!;
    expect(prince).toMatchObject({ matchStatus: 'matched', owned: true });
    expect(prince.match!.work_id).toBe('OL10263W');
    expect(prince.copies[0]).toMatchObject({
      location: 'Chambre des enfants',
      status: 'home',
      borrower: null,
    });
    const ecume = result.books.find((b) => b.title === "L'Écume des jours")!;
    expect(ecume).toMatchObject({ matchStatus: 'matched', owned: false, copies: [] });
    // The image is deleted afterwards.
    expect(await storage(alice.user, 'GET', path)).not.toBe(200);
  });

  it('names the borrower of a lent copy', async () => {
    const copy = await rpc<{ id: string }>(alice.user, 'add_copy', {
      p_title: 'Le petit prince',
      p_ol_work_id: 'OL10263W',
      p_household_id: alice.householdId,
    });
    await rpc(alice.user, 'lend_copy', { p_copy_id: copy.id, p_to_name: 'Paul' });
    const { status, body } = await callFunction('photo-search', alice.user, {
      image: Buffer.concat([JPEG, Buffer.alloc(200)]).toString('base64'),
      mimeType: 'image/jpeg',
    });
    expect(status).toBe(200);
    const prince = PhotoSearchResponseSchema.parse(body).books.find(
      (b) => b.title === 'Le Petit Prince',
    )!;
    const lent = prince.copies.find((c) => c.id === copy.id);
    expect(lent).toMatchObject({ status: 'lent_out', borrower: { name: 'Paul' } });
    expect(Date.parse(lent!.borrower!.since)).toBeGreaterThan(Date.now() - 60_000);
  });

  it('accepts a small inline image', async () => {
    const { status, body } = await callFunction('photo-search', bob.user, {
      image: Buffer.concat([JPEG, Buffer.alloc(200)]).toString('base64'),
      mimeType: 'image/jpeg',
    });
    expect(status).toBe(200);
    // Bob owns nothing.
    expect(PhotoSearchResponseSchema.parse(body).books.every((b) => !b.owned)).toBe(true);
  });

  it("refuses another household's image", async () => {
    const path = photoSearchPath(alice.householdId, randomUUID());
    expect(await storage(alice.user, 'POST', path, JPEG)).toBe(200);
    const response = await callFunction('photo-search', bob.user, { path });
    expect(response.status).toBe(404);
    expect(await storage(alice.user, 'DELETE', path)).toBe(200);
  });
});
