import type { CatalogueHit } from '@exlibris/shared';
import { describe, expect, it } from 'vitest';
import { withBnfWorks } from './run.ts';

const hit = (id: string, score: number): CatalogueHit => ({
  id,
  title: id,
  subtitle: null,
  authors: [],
  cover_id: null,
  first_publish_year: null,
  editions_count: 1,
  _rankingScore: score,
});

describe('withBnfWorks', () => {
  it('adds the BnF works of the second catalogue, ranked with the first one', async () => {
    const catalogue = withBnfWorks(
      { search: async (queries) => queries.map(() => [hit('OL1W', 0.9), hit('OL2W', 0.5)]) },
      {
        search: async (queries) =>
          queries.map(() => [hit('OL3W', 0.99), hit('BNF00000000000000aaW', 0.7)]),
      },
    );
    const [hits] = await catalogue.search(['q']);
    // Open Library works of the second catalogue are left out: production has them.
    expect(hits!.map((h) => h.id)).toEqual(['OL1W', 'BNF00000000000000aaW', 'OL2W']);
  });
});
