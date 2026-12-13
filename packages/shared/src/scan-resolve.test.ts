import { describe, expect, it } from 'vitest';
import type { CatalogueHit } from './scan-matching.ts';
import {
  buildResolvePrompt,
  nearbyText,
  parseQueryAnswer,
  parseResolveAnswer,
  resolveCandidates,
  type ResolveItem,
} from './scan-resolve.ts';

const hit = (id: string, title: string, authors: string[], editions = 1): CatalogueHit => ({
  id,
  title,
  subtitle: null,
  authors,
  cover_id: null,
  first_publish_year: null,
  editions_count: editions,
  _rankingScore: 0.9,
});

const item: ResolveItem = {
  ref: 1,
  title: 'Éclipse totale',
  author: 'Jo Nesbø',
  nearby: ['JO NESBØ'],
  candidates: [
    {
      work_id: 'OL1W',
      title: 'Éclipse totale',
      subtitle: null,
      authors: ['John Brunner'],
      first_publish_year: 1974,
      editions_count: 3,
    },
    {
      work_id: 'OL2W',
      title: 'Eclipse totale',
      subtitle: null,
      authors: ['Jo Nesbø'],
      first_publish_year: 2023,
      editions_count: 2,
    },
  ],
};

describe('resolveCandidates', () => {
  it('keeps one entry per work, the right author first', () => {
    const candidates = resolveCandidates({ title: 'Éclipse totale', author: 'Jo Nesbø' }, [
      hit('OL1W', 'Éclipse totale', ['John Brunner'], 9),
      hit('OL2W', 'Eclipse totale', ['Jo Nesbø']),
      hit('OL1W', 'Éclipse totale', ['John Brunner'], 9),
    ]);
    expect(candidates.map((c) => c.work_id)).toEqual(['OL2W', 'OL1W']);
  });
});

describe('nearbyText', () => {
  it('keeps the lines on or next to the spine', () => {
    const lines = [
      {
        text: 'JO NESBØ',
        confidence: 1,
        box: [0.41, 0.2, 0.02, 0.3] as [number, number, number, number],
      },
      {
        text: 'far away',
        confidence: 1,
        box: [0.8, 0.2, 0.02, 0.3] as [number, number, number, number],
      },
    ];
    expect(nearbyText(lines, [0.4, 0.1, 0.03, 0.5])).toEqual(['JO NESBØ']);
    expect(nearbyText(lines, null)).toEqual([]);
  });
});

describe('answers', () => {
  it('lists every book and its works in the prompt', () => {
    const { user } = buildResolvePrompt([item]);
    expect(user).toContain('Book 1');
    expect(user).toContain('OL2W');
    expect(user).toContain('JO NESBØ');
  });

  it('reads the picks and drops invented works', () => {
    const answer =
      'Here:\n```json\n{"books":[{"book":1,"work":"OL2W","sure":true},{"book":2,"work":"OL9W","sure":true}]}\n```';
    expect(parseResolveAnswer(answer, [item, { ...item, ref: 2 }])).toEqual([
      { ref: 1, workId: 'OL2W', sure: true },
      { ref: 2, workId: null, sure: false },
    ]);
    expect(parseResolveAnswer('no idea', [item])).toEqual([]);
  });

  it('reads the extra searches, two at most per book', () => {
    const answer =
      '{"books":[{"book":1,"queries":["Eclipse totale Nesbø","x","Nesbø Eclipse","third one"]},{"book":7,"queries":["x y"]}]}';
    expect(parseQueryAnswer(answer, [1])).toEqual(
      new Map([[1, ['Eclipse totale Nesbø', 'Nesbø Eclipse']]]),
    );
  });
});
