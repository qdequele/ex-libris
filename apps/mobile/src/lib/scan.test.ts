import type { PhotoSearchBook, ScanCandidate, ScanItem } from '@exlibris/shared';
import { describe, expect, it } from 'vitest';

import { ownedCopyPhrase, photoSearchAnswer, sortAnswers } from './photo-search-answer';
import { bboxToPixelRect, cropLayout, fitContain, hitTestBoxes, padBbox } from './scan-crop';
import {
  backoffDelay,
  EMPTY_QUEUE,
  hasActiveJobs,
  isSettled,
  nextQueuedJob,
  persistableJobs,
  photoDisplay,
  queueReducer,
  type PhotoJob,
  type QueueState,
} from './scan-queue-state';
import {
  authorsOf,
  buildDecisionsPayload,
  canonicalItemId,
  cleanLocation,
  defaultDecision,
  groupReviewItems,
  reviewCounts,
  workOf,
  type Decisions,
} from './scan-review';
import { scanBoard } from './scan-result';
import { scanSummary } from './scan-summary';

const SESSION = '11111111-1111-4111-8111-111111111111';
const PHOTO = '22222222-2222-4222-8222-222222222222';
const HOUSEHOLD = '33333333-3333-4333-8333-333333333333';

let counter = 0;
function uuid(): string {
  counter += 1;
  return `00000000-0000-4000-8000-${String(counter).padStart(12, '0')}`;
}

function candidate(workId: string, title: string, coverId: number | null = 42): ScanCandidate {
  return {
    work_id: workId,
    title,
    subtitle: null,
    authors: ['Auteur'],
    cover_id: coverId,
    first_publish_year: 1950,
    editions_count: 10,
    score: 0.9,
    title_similarity: 0.95,
    author_match: true,
  };
}

function item(overrides: Partial<ScanItem> = {}): ScanItem {
  return {
    id: uuid(),
    session_id: SESSION,
    photo_id: PHOTO,
    source: 'vision',
    raw_title: 'Titre',
    raw_author: null,
    confidence: 0.9,
    bbox: [0.1, 0.1, 0.05, 0.8],
    notes: null,
    unreadable: false,
    match_status: 'matched',
    proposed_work_id: 'OL1W',
    candidates: [candidate('OL1W', 'Titre')],
    duplicate_of_item_id: null,
    existing_copy_id: null,
    resolution: null,
    copy_id: null,
    spine_crop_path: null,
    run_id: null,
    created_at: '2026-12-11T10:00:00Z',
    resolved_at: null,
    ...overrides,
  };
}

function job(overrides: Partial<PhotoJob> = {}): PhotoJob {
  return {
    photoId: uuid(),
    sessionId: SESSION,
    householdId: HOUSEHOLD,
    uri: 'file:///photo.jpg',
    thumbUri: null,
    stage: 'queued',
    attempts: 0,
    error: null,
    progress: null,
    createdAt: 0,
    ...overrides,
  };
}

describe('scan queue reducer', () => {
  it('runs jobs in order and counts attempts', () => {
    const a = job();
    const b = job();
    let state: QueueState = queueReducer(EMPTY_QUEUE, { type: 'enqueue', job: a });
    state = queueReducer(state, { type: 'enqueue', job: b });
    state = queueReducer(state, { type: 'enqueue', job: a });
    expect(state.jobs).toHaveLength(2);
    expect(nextQueuedJob(state)?.photoId).toBe(a.photoId);

    state = queueReducer(state, { type: 'stage', photoId: a.photoId, stage: 'preparing' });
    expect(state.jobs[0]?.attempts).toBe(1);
    expect(nextQueuedJob(state)?.photoId).toBe(b.photoId);
    state = queueReducer(state, { type: 'stage', photoId: a.photoId, stage: 'uploading' });
    state = queueReducer(state, { type: 'progress', photoId: a.photoId, done: 2, total: 10 });
    expect(state.jobs[0]?.progress).toEqual({ done: 2, total: 10 });
    expect(hasActiveJobs(state, SESSION)).toBe(true);
  });

  it('fails, retries and never restarts a sent job', () => {
    const a = job({ stage: 'uploading', attempts: 1 });
    let state: QueueState = { jobs: [a] };
    state = queueReducer(state, { type: 'fail', photoId: a.photoId, error: 'réseau' });
    expect(state.jobs[0]).toMatchObject({ stage: 'failed', error: 'réseau' });
    expect(nextQueuedJob(state)).toBeNull();
    expect(hasActiveJobs(state, SESSION)).toBe(false);

    // Retry only applies to a failed job.
    state = queueReducer(state, { type: 'retry', photoId: a.photoId });
    expect(state.jobs[0]?.stage).toBe('queued');
    const unchanged = queueReducer(state, { type: 'retry', photoId: a.photoId });
    expect(unchanged).toBe(state);

    state = queueReducer(state, { type: 'stage', photoId: a.photoId, stage: 'preparing' });
    expect(state.jobs[0]?.attempts).toBe(2);
    state = queueReducer(state, { type: 'stage', photoId: a.photoId, stage: 'sent' });
    expect(persistableJobs(state)).toHaveLength(0);
  });

  it('hydrates interrupted jobs as queued and drops sent ones', () => {
    const running = job({ stage: 'uploading', progress: { done: 1, total: 4 } });
    const failed = job({ stage: 'failed', error: 'x' });
    const sent = job({ stage: 'sent' });
    const state = queueReducer(EMPTY_QUEUE, { type: 'hydrate', jobs: [running, failed, sent] });
    expect(state.jobs.map((j) => j.stage)).toEqual(['queued', 'failed']);
    expect(state.jobs[0]?.progress).toBeNull();
  });

  it('removes a session and resets', () => {
    const other = job({ sessionId: '44444444-4444-4444-8444-444444444444' });
    let state: QueueState = { jobs: [job(), other] };
    state = queueReducer(state, { type: 'removeSession', sessionId: SESSION });
    expect(state.jobs).toEqual([other]);
    expect(queueReducer(state, { type: 'reset' })).toBe(EMPTY_QUEUE);
  });

  it('backs off exponentially with a cap', () => {
    expect(backoffDelay(1, 0)).toBe(500);
    expect(backoffDelay(2, 0)).toBe(1000);
    expect(backoffDelay(3, 0)).toBe(2000);
    expect(backoffDelay(10, 0)).toBe(8000);
    expect(backoffDelay(1, 1)).toBe(600);
  });
});

describe('photo display state', () => {
  it('follows the device job, then the server', () => {
    expect(photoDisplay(job({ stage: 'queued' }), undefined).state).toBe('preparing');
    expect(photoDisplay(job({ stage: 'starting' }), undefined).state).toBe('uploading');
    expect(photoDisplay(job({ stage: 'failed', error: 'e' }), undefined)).toEqual({
      state: 'error',
      retry: 'local',
      error: 'e',
    });
    expect(photoDisplay(job({ stage: 'sent' }), undefined).state).toBe('analysing');
    expect(photoDisplay(undefined, { status: 'processing', error: null }).state).toBe('analysing');
    expect(photoDisplay(job({ stage: 'sent' }), { status: 'done', error: null }).state).toBe(
      'done',
    );
    const serverError = photoDisplay(undefined, { status: 'error', error: 'vision' });
    expect(serverError).toEqual({ state: 'error', retry: 'server', error: 'vision' });
    expect(isSettled(serverError)).toBe(true);
    // A local job not yet sent wins over a server row created before the upload.
    expect(
      photoDisplay(job({ stage: 'uploading' }), { status: 'uploaded', error: null }).state,
    ).toBe('uploading');
  });
});

describe('review grouping', () => {
  it('puts each item in its section and collapses duplicates', () => {
    const matched = item({ bbox: [0.5, 0, 0.05, 1] });
    const first = item({ bbox: [0.1, 0, 0.05, 1] });
    const duplicate = item({ duplicate_of_item_id: first.id, photo_id: uuid() });
    const owned = item({ existing_copy_id: uuid() });
    const ambiguous = item({
      match_status: 'ambiguous',
      proposed_work_id: null,
      candidates: [candidate('OL2W', 'A'), candidate('OL3W', 'B')],
    });
    const notFound = item({
      match_status: 'not_found',
      proposed_work_id: null,
      candidates: [],
      confidence: 0.5,
    });
    const unreadable = item({
      raw_title: null,
      unreadable: true,
      match_status: null,
      proposed_work_id: null,
      candidates: [],
    });
    const manual = item({
      source: 'manual',
      photo_id: null,
      bbox: null,
      match_status: null,
      raw_title: 'Oublié',
    });
    const resolved = item({ resolution: 'accepted' });

    const sections = groupReviewItems(
      [matched, first, duplicate, owned, ambiguous, notFound, unreadable, manual, resolved],
      {},
    );
    expect(sections.found.map((e) => e.item.id)).toEqual([first.id, matched.id, manual.id]);
    expect(sections.found[0]?.duplicates.map((d) => d.id)).toEqual([duplicate.id]);
    expect(sections.owned.map((e) => e.item.id)).toEqual([owned.id]);
    expect(sections.toClarify.map((e) => e.item.id)).toEqual([ambiguous.id]);
    expect(sections.notFound.map((e) => e.item.id)).toEqual([notFound.id]);
    expect(sections.unreadable.map((e) => e.item.id)).toEqual([unreadable.id]);
    expect(sections.duplicateCount).toBe(1);

    // Defaults: found checked, owned unchecked, the rest skipped; manual kept as custom.
    expect(sections.found[0]?.decision).toEqual({ action: 'accepted' });
    expect(sections.owned[0]?.decision).toEqual({ action: 'skipped' });
    expect(sections.toClarify[0]?.decision).toEqual({ action: 'skipped' });
    expect(sections.found[2]?.decision).toEqual({
      action: 'saved_custom',
      title: 'Oublié',
      authors: [],
    });
    expect(reviewCounts(sections, {})).toEqual({ toAdd: 3, unsettled: 1 });
    expect(canonicalItemId([first, duplicate], duplicate.id)).toBe(first.id);
    expect(canonicalItemId([first, duplicate], first.id)).toBe(first.id);
  });

  it('adds a spine read clearly but absent from the catalogue as a personal book', () => {
    const clear = item({
      raw_title: "L'Attrape-cœurs",
      raw_author: 'J. D. Salinger',
      match_status: 'not_found',
      proposed_work_id: null,
      candidates: [],
      confidence: 0.95,
    });
    const cut = item({
      raw_title: '...ande Ro...',
      match_status: 'not_found',
      proposed_work_id: null,
      candidates: [],
      confidence: 0.95,
    });
    const sections = groupReviewItems([clear, cut], {});
    expect(sections.outsideCatalogue.map((e) => e.item.id)).toEqual([clear.id]);
    expect(sections.notFound.map((e) => e.item.id)).toEqual([cut.id]);
    expect(sections.outsideCatalogue[0]?.decision).toEqual({
      action: 'saved_custom',
      title: "L'Attrape-cœurs",
      authors: ['J. D. Salinger'],
    });
    expect(reviewCounts(sections, {})).toEqual({ toAdd: 1, unsettled: 0 });
    // Unchecked, it stays in its section and adds nothing.
    const skipped = groupReviewItems([clear], { [clear.id]: { action: 'skipped' } });
    expect(skipped.outsideCatalogue[0]?.decision).toEqual({ action: 'skipped' });
    expect(reviewCounts(skipped, {}).toAdd).toBe(0);
  });

  it('keeps an item whose original is missing as its own entry', () => {
    const orphan = item({ duplicate_of_item_id: uuid() });
    const sections = groupReviewItems([orphan], {});
    expect(sections.found).toHaveLength(1);
    expect(sections.duplicateCount).toBe(0);
  });

  it('applies user decisions', () => {
    const found = item();
    const ambiguous = item({
      match_status: 'ambiguous',
      proposed_work_id: null,
      candidates: [candidate('OL2W', 'A', 7), candidate('OL3W', 'B')],
    });
    const decisions: Decisions = {
      [found.id]: { action: 'skipped' },
      [ambiguous.id]: {
        action: 'chose_candidate',
        work: { workId: 'OL2W', title: 'A', authors: ['X'], coverId: 7 },
      },
    };
    const sections = groupReviewItems([found, ambiguous], decisions);
    expect(sections.found[0]?.decision.action).toBe('skipped');
    expect(sections.toClarify[0]?.decision.action).toBe('chose_candidate');
    expect(reviewCounts(sections, decisions)).toEqual({ toAdd: 1, unsettled: 0 });
    expect(workOf(found, { action: 'accepted' })?.workId).toBe('OL1W');
    expect(workOf(ambiguous, { action: 'skipped' })).toBeNull();
  });

  it('defaults unreadable and duplicate items to skipped', () => {
    expect(defaultDecision(item({ raw_title: null, unreadable: true }))).toEqual({
      action: 'skipped',
    });
    expect(defaultDecision(item({ duplicate_of_item_id: uuid() }))).toEqual({ action: 'skipped' });
  });
});

describe('commit payload', () => {
  it('builds one decision per open item', () => {
    const found = item();
    const owned = item({ existing_copy_id: uuid() });
    const notFound = item({
      match_status: 'not_found',
      proposed_work_id: null,
      candidates: [],
      raw_author: 'Jean Dupont & Marie Curie',
    });
    const unreadable = item({ raw_title: null, unreadable: true, match_status: null });
    const named = item({ raw_title: null, unreadable: true, match_status: null });
    const resolved = item({ resolution: 'accepted' });
    const decisions: Decisions = {
      [notFound.id]: { action: 'saved_custom', title: '  Mon livre ', authors: ['Jean', ' '] },
      [named.id]: {
        action: 'chose_candidate',
        work: { workId: 'OL9W', title: 'Nommé', authors: [], coverId: 0 },
      },
      // An `accepted` decision on an item without a proposed work cannot be sent as such.
      [unreadable.id]: { action: 'accepted' },
    };
    const payload = buildDecisionsPayload(
      [found, owned, notFound, unreadable, named, resolved],
      decisions,
    );
    expect(payload).toEqual([
      { item_id: found.id, action: 'accepted' },
      { item_id: owned.id, action: 'skipped' },
      { item_id: notFound.id, action: 'saved_custom', title: 'Mon livre', authors: ['Jean'] },
      { item_id: unreadable.id, action: 'skipped' },
      {
        item_id: named.id,
        action: 'chose_candidate',
        work_id: 'OL9W',
        title: 'Nommé',
        authors: [],
        cover_id: null,
      },
    ]);
  });

  it('cleans the location and splits authors', () => {
    expect(cleanLocation('  Salon,   grande bibliothèque ')).toBe('Salon, grande bibliothèque');
    expect(cleanLocation('   ')).toBeNull();
    expect(cleanLocation('x'.repeat(300))).toHaveLength(200);
    expect(authorsOf('Jean Dupont & Marie Curie')).toEqual(['Jean Dupont', 'Marie Curie']);
    expect(authorsOf('Goscinny et Uderzo')).toEqual(['Goscinny', 'Uderzo']);
    expect(authorsOf(null)).toEqual([]);
  });
});

describe('crop geometry', () => {
  it('pads and clamps boxes', () => {
    const padded = padBbox([0, 0, 0.1, 0.5], 0.1);
    [0, 0, 0.11, 0.55].forEach((value, i) => expect(padded[i]).toBeCloseTo(value));
    const [x, , w] = padBbox([0.95, 0, 0.05, 1], 0.5);
    expect(x).toBeCloseTo(0.925);
    expect(x + w).toBeCloseTo(1);
  });

  it('converts a bbox to a pixel rectangle inside the image', () => {
    expect(bboxToPixelRect([0.1, 0.2, 0.05, 0.5], { width: 1000, height: 800 })).toEqual({
      originX: 100,
      originY: 160,
      width: 50,
      height: 400,
    });
    const edge = bboxToPixelRect([0.99, 0.99, 0.01, 0.01], { width: 100, height: 100 }, 1);
    expect(edge.originX + edge.width).toBeLessThanOrEqual(100);
    expect(edge.width).toBeGreaterThanOrEqual(1);
  });

  it('lays out a crop inside a frame', () => {
    const layout = cropLayout(
      [0.5, 0, 0.1, 1],
      { width: 4000, height: 3000 },
      {
        width: 60,
        height: 120,
      },
      0,
    );
    // Crop of 400 × 3000 px fitted in 60 × 120: limited by the height.
    expect(layout.height).toBe(120);
    expect(layout.width).toBe(16);
    expect(layout.imageHeight).toBeCloseTo(120);
    expect(layout.imageWidth).toBeCloseTo(160);
    expect(layout.left).toBeCloseTo(-80);
    expect(layout.top).toBeCloseTo(0);
  });

  it('fits a photo and finds the tapped box', () => {
    expect(fitContain({ width: 400, height: 300 }, { width: 200, height: 200 })).toEqual({
      width: 200,
      height: 150,
      left: 0,
      top: 25,
    });
    const wide = { id: 'wide', bbox: [0, 0, 0.5, 1] as [number, number, number, number] };
    const thin = { id: 'thin', bbox: [0.2, 0, 0.05, 1] as [number, number, number, number] };
    const none = { id: 'none', bbox: null };
    expect(hitTestBoxes([wide, thin, none], 0.22, 0.5)?.id).toBe('thin');
    expect(hitTestBoxes([wide, thin], 0.4, 0.5)?.id).toBe('wide');
    expect(hitTestBoxes([wide, thin], 0.9, 0.5)).toBeNull();
  });
});

describe('scan summary', () => {
  it('formats the headline and details', () => {
    expect(
      scanSummary({ added: 143, custom: 6, alreadyOwned: 2, skipped: 1, unreadable: 3 }, 'Salon'),
    ).toEqual({
      headline: '149 livres ajoutés',
      details: [
        'dont 6 enregistrés hors catalogue',
        'Rangés dans : Salon',
        '2 livres étaient déjà dans ta bibliothèque',
        '1 livre ignoré',
        '3 tranches illisibles',
      ],
    });
    expect(scanSummary({ added: 1, custom: 0, alreadyOwned: 0, skipped: 0 }, null)).toEqual({
      headline: '1 livre ajouté',
      details: [],
    });
    expect(
      scanSummary({ added: 0, custom: 0, alreadyOwned: 0, skipped: 4 }, 'Salon').headline,
    ).toBe('Aucun livre ajouté');
    // A scan that only saved books outside the catalogue still leads with what was added.
    expect(scanSummary({ added: 0, custom: 1, alreadyOwned: 0, skipped: 0 }, null)).toEqual({
      headline: '1 livre ajouté',
      details: ['dont 1 enregistré hors catalogue'],
    });
  });
});

describe('photo search answer', () => {
  const work = candidate('OL1W', 'Le Petit Prince');
  const base: PhotoSearchBook = {
    title: 'Le Petit Prince',
    author: null,
    confidence: 0.9,
    bbox: null,
    unreadable: false,
    matchStatus: 'matched',
    match: work,
    candidates: [work],
    owned: false,
    copies: [],
  };
  const copy = {
    id: uuid(),
    householdId: HOUSEHOLD,
    title: 'Le Petit Prince',
    location: 'Salon, étagère 2',
    status: 'home' as const,
    borrower: null,
    workId: 'OL1W',
  };

  it('answers owned, not owned, ambiguous, not found and unreadable', () => {
    expect(photoSearchAnswer({ ...base, owned: true, copies: [copy] })).toMatchObject({
      kind: 'owned',
      copies: [copy],
    });
    expect(photoSearchAnswer(base)).toMatchObject({ kind: 'not_owned', work });
    const ambiguous = photoSearchAnswer({
      ...base,
      matchStatus: 'ambiguous',
      match: null,
      candidates: [work, candidate('OL2W', 'Le Prince')],
      copies: [copy],
    });
    expect(ambiguous.kind).toBe('ambiguous');
    if (ambiguous.kind === 'ambiguous') expect(ambiguous.ownedWorkIds.has('OL1W')).toBe(true);
    expect(
      photoSearchAnswer({ ...base, matchStatus: 'not_found', match: null, candidates: [] }),
    ).toEqual({ kind: 'not_found', title: 'Le Petit Prince', author: null });
    expect(
      photoSearchAnswer({ ...base, title: null, unreadable: true, matchStatus: 'not_found' }),
    ).toEqual({ kind: 'unreadable' });
    expect(
      sortAnswers([{ kind: 'unreadable' }, { kind: 'not_owned', work }]).map((a) => a.kind),
    ).toEqual(['not_owned', 'unreadable']);
  });

  it('phrases where the copy is', () => {
    expect(ownedCopyPhrase(copy)).toBe('Oui, dans Salon, étagère 2');
    expect(ownedCopyPhrase({ ...copy, location: null })).toBe('Oui, il est dans ta bibliothèque');
    expect(
      ownedCopyPhrase({
        ...copy,
        status: 'lent_out',
        borrower: { name: 'Paul', since: '2027-03-03' },
      }),
    ).toBe('Oui, prêté à Paul depuis le 3 mars 2027');
    expect(ownedCopyPhrase({ ...copy, status: 'lent_out' })).toBe('Oui, mais il est prêté');
    expect(ownedCopyPhrase({ ...copy, status: 'given_away' })).toBe('Tu l’as donné');
  });
});

describe('scanBoard', () => {
  const sections = (items: ScanItem[]) => groupReviewItems(items, {});

  it('counts the ready, doubtful and owned books', () => {
    const board = scanBoard(
      sections([
        item(),
        item(),
        item({ match_status: 'ambiguous', proposed_work_id: null }),
        item({
          match_status: 'not_found',
          proposed_work_id: null,
          candidates: [],
          confidence: 0.4,
        }),
        item({ match_status: 'not_found', proposed_work_id: null, candidates: [] }),
        item({ existing_copy_id: uuid() }),
      ]),
      40,
    );
    // The clearly read book outside the catalogue is ready, as a personal book.
    expect(board).toMatchObject({ found: 6, ready: 3, toCheck: 2, owned: 1, hiddenSpines: 0 });
    expect(board.spines.filter((spine) => spine.doubtful)).toHaveLength(2);
  });

  it('draws the spines left to right, the same way every time, up to the limit', () => {
    const items = [0.5, 0.1, 0.3].map((x) => item({ bbox: [x, 0.1, 0.05, 0.8] }));
    const first = scanBoard(sections(items), 2);
    expect(first.spines.map((spine) => spine.id)).toEqual([items[1]?.id, items[2]?.id]);
    expect(first.hiddenSpines).toBe(1);
    expect(scanBoard(sections(items), 2).spines).toEqual(first.spines);
    for (const spine of first.spines) {
      expect(spine.height).toBeGreaterThanOrEqual(0.62);
      expect(spine.height).toBeLessThanOrEqual(1);
    }
  });
});
