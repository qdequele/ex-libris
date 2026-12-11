# eval-scan

Measures the shelf scan on real, annotated photos: the same code as the `scan-shelf` Edge
Function (tiling of `packages/shared`, vision provider and pipeline of
`supabase/functions/_shared`), run from Node with `sharp` cutting the tiles like the app does.

```sh
export VISION_API_KEY=…                     # AI Gateway key (never commit it)
pnpm meili:up                               # the local catalogue (exlibris_books)
pnpm eval:scan                              # photos of eval/shelves/
pnpm eval:scan path/to/photos --json report.json
pnpm eval:scan --provider fixture           # dry run without key (canned answers)
```

Other variables, as for the functions: `VISION_BASE_URL` (default
`https://ai-gateway.meilisearch.com/v1`), `VISION_MODEL` (`anthropic/claude-sonnet-5-5`),
`VISION_FALLBACK_MODEL` (`openai/gpt-5.5`), `VISION_TIMEOUT_MS`. The Meilisearch key
(`MEILI_TENANT_PARENT_KEY`) and URL (`MEILI_PUBLIC_URL`) are read from the environment, then from
`supabase/functions/.env`. `VISION_PROVIDER=fixture` in that file is ignored: pass `--provider`.

## Annotation format

One JSON file next to each photo, same name: `salon-1.jpg` + `salon-1.json`.

```json
{
  "books": [
    { "title": "Le Petit Prince", "author": "Antoine de Saint-Exupéry" },
    { "title": "Germinal", "author": "Émile Zola", "workId": "OL118986W" },
    { "title": "Carnet de recettes de Mamie", "author": null }
  ],
  "notes": "evening light, second shelf slightly blurred"
}
```

- List every book visible on the photo, readable or not, as printed on it (title, author).
- `workId` (optional): the Open Library work, for an exact check. Without it a predicted work
  counts as the book when its title is similar (≥ 0.85, same normalisation as the matching) and
  its authors are consistent.
- Books outside the catalogue (family books, small publishers) stay in the list: they lower the
  recall, as they do for the user.

## Metrics

Per photo and overall:

- **recall**: annotated books found, i.e. `matched` to the right work, or `ambiguous` with the
  right work among the candidates (target ≥ 85 %);
- **precision**: `matched` items whose work is on the photo (target ≥ 95 %); a duplicate
  detection of a right book is not an error;
- counts of `ambiguous` (and how many contain the right book), `not_found`, unreadable spines;
- vision calls, input/output tokens, latency, fallback use.

The matching thresholds (`packages/shared/src/scan-matching.ts`) are not calibrated: they were set
on synthetic cases and the fixture shelf. Calibrate them here before trusting the targets.
