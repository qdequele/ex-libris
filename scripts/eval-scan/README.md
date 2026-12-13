# eval-scan

Measures the shelf scan on real, annotated photos: the same code as the `scan-shelf` Edge
Function (tiling of `packages/shared`, vision provider and pipeline of
`supabase/functions/_shared`), run from Node with `sharp` cutting the tiles like the app does.
The plan it serves is `docs/SCAN-CALIBRATION.md`.

```sh
pnpm eval:scan --help

# 1. Draft the book lists of new photos (Opus 5.5), then correct them by hand
pnpm eval:scan --draft-annotations

# 2. Measure a model on the tuning photos, saving its answers (paid, once per model)
pnpm eval:scan --split train --model anthropic/claude-sonnet-5-5 --save-vision

# 3. Everything after that replays the saved answers: no key, no call, no cost
pnpm eval:scan --split train --model anthropic/claude-sonnet-5-5 --from-vision
pnpm eval:scan --split train --model anthropic/claude-sonnet-5-5 --from-vision \
  --sweep --write-thresholds thresholds.json

# 4. Check the chosen thresholds once on the held-out photos
pnpm eval:scan --split holdout --model anthropic/claude-sonnet-5-5 --save-vision \
  --thresholds thresholds.json

# Other ways of asking: the whole photo in one call, Apple Vision's text given to the model
pnpm eval:scan --split train --model anthropic/claude-haiku-5-5 --save-vision --whole-photo
pnpm eval:scan --split train --model anthropic/claude-sonnet-5-5 --save-vision --whole-photo --apple-ocr

# Dry run without a key (canned answers)
pnpm eval:scan --provider fixture

# Real scans: copy them from Supabase, then replay what the app read (matching only, free)
pnpm eval:scan --pull-scans
pnpm eval:scan eval/scans/<date>_<session> --from-scan
# ... with a model in the loop for the books left unsettled (it may search again first)
pnpm eval:scan eval/scans/<date>_<session> --from-scan --resolve anthropic/claude-sonnet-5-5 --resolve-queries
# Improve its instructions automatically (tuning photos, then checked on the held-out ones)
pnpm --filter @exlibris/eval-scan exec tsx src/optimize-prompt.ts ../../eval/scans/<date>_<session> \
  --resolve anthropic/claude-sonnet-5-5 -- --from-scan --resolve-queries
```

## Real scans

`--pull-scans` copies every shelf scan of the linked Supabase project (`supabase link`; read
through the Supabase CLI, no key here) into `eval/scans/<date>_<session>/`, ignored by git: per
photo, `<photo>.jpg` and `<photo>.scan.json` (the text the phone read, what the model read, the
candidates, the user's decisions). Photos already copied are not copied again. Their annotation is
drafted and corrected as for any photo (`--draft-annotations --whole-photo --phone-ocr` asks the
way the app does).

- `--from-scan` takes the books the app read from `<photo>.scan.json` instead of asking a model:
  only the matching runs, so a change of matching is measured on real scans for free.
- `--phone-ocr` gives the model the text the phone read during the scan, as the app does.
- `--mistral-ocr` gives it the text Mistral's OCR reads instead (`mistral/mistral-ocr-4-1`
  through the Gateway, kept in `<dir>/.cache/ocr/mistral`).

## Model in the loop

`--resolve <model>` asks a model about every book the matching leaves ambiguous or not found, one
call per photo, text only: what was read, the phone's text next to the spine, and the catalogue
works found. It picks a work or none, and says whether it is sure. A sure pick counts as matched; an
unsure one as a choice offered first. `--resolve-queries` lets it propose other searches first (an
original title, a corrected spelling); `--resolve-prompt <file>` replaces its instructions
(`RESOLVE_INSTRUCTIONS` in `packages/shared/src/scan-resolve.ts`). Answers are saved under
`<cache>/resolve/<model>/`, keyed by the prompt: a replay costs nothing.

`src/optimize-prompt.ts` rewrites those instructions in rounds: it scores them on the tuning
photos, gives the mistakes (wrong picks, books missed) to a stronger model (`--writer`, Opus 5.5 by
default), keeps a rewrite only if it scores better (a wrong pick weighs five right ones), and
checks the kept version on the held-out photos.

## Configuration

Read, first value found, from the environment, the root `.env.local` (only the names below; that
file also holds the ingestion's admin key, never used here), then `supabase/functions/.env`:

- `GATEWAY_API_KEY` (or `VISION_API_KEY`): the AI Gateway key. Never written to a report or a
  saved answer.
- `EVAL_MEILI_URL` / `EVAL_MEILI_KEY`: the catalogue the matching searches, a search-only key.
  Point them at the production catalogue: the local one holds a fifth of the works, and a book
  missing from it would count against the scan. Without them, the local Meilisearch
  (`MEILI_PUBLIC_URL`, `MEILI_TENANT_PARENT_KEY` of `supabase/functions/.env`).
- `VISION_MODEL`, `VISION_FALLBACK_MODEL`, `VISION_BASE_URL`, `VISION_TIMEOUT_MS`: as for the
  functions. `--model` overrides the model and drops the fallback (a comparison must not mix
  models) unless `--fallback` names one. `VISION_PROVIDER=fixture` in `supabase/functions/.env` is
  ignored: pass `--provider fixture`.

## Ways of asking

By default each photo is cut into tiles as the app does (12 calls for a 24 MP iPhone photo).

- `--whole-photo` sends the whole photo instead, upright and reduced to 1568 px on its longest
  side, in one call, with a prompt that says so.
- `--apple-ocr` runs Apple's on-device text recognition (the Vision framework iOS uses, in
  `ocr/apple-ocr.swift`) on the photo and appends the lines it read, with their positions, to the
  prompt of each image (with tiles, each tile gets the lines centred in it). macOS only: the tool
  is compiled once with `xcrun swiftc` into `<dir>/.cache/ocr/bin`, and its lines are kept per
  photo in `<dir>/.cache/ocr/apple`.

The two combine. Without either option the prompt is the app's, unchanged.

## Saved answers

`--save-vision` writes each image's answer to `<dir>/.cache/vision/<model>/<prompt
version>[/<variant>]/<photo>/<image>.json`, the variant being `whole`, `tiles+apple-ocr` or
`whole+apple-ocr` for the options above (`--cache` to put them elsewhere); replay with the same
options. `--from-vision` reads them back instead of calling the model. Photos without a corrected
list are read too when answers are saved (`--save-vision`): the report lists what the model read and
what it cost, and they are scored for free with `--from-vision` once their `<name>.json` exists. An
answer is reused only for the same photo file and the same tile: a replaced photo, a new tiling or a
new prompt version (`VISION_PROMPT_VERSION`) makes the replay fail rather than score stale answers.
`--draft-annotations` always saves, so the drafting model is measured for free afterwards.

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
- `otherTitles` (optional): other titles of the same book, the original or a translation, as the
  catalogue may hold it (`"L'Attrape-cœurs"` is the work `"The Catcher in the Rye"`).
- `workId` (optional): the Open Library work, for an exact check. Without it a predicted work
  counts as the book when its title is similar (≥ 0.85, same normalisation as the matching) and
  its authors are consistent.
- Books outside the catalogue (family books, small publishers) stay in the list: they lower the
  recall, as they do for the user. The report says which ones the catalogue lacks (searched with
  the matching's own queries) and gives the recall on the others too.

## Tuning and held-out photos

`--split train` and `--split holdout` pick two thirds and one third of the photos, by a hash of
their name: a photo never changes side when others are added. Tune on `train`; check the result
once on `holdout`. Thresholds tuned and checked on the same photos look better than they are.

## Metrics

Per photo and overall:

- **recall**: annotated books found, i.e. `matched` to the right work, or `ambiguous` with the
  right work among the candidates (target ≥ 85 %), over all books and over the books the
  catalogue holds;
- **precision**: `matched` items whose work is on the photo (target ≥ 95 %); a duplicate
  detection of a right book is not an error;
- **no choice to make**: books `matched` right, over all books: what the user gets for free;
- counts of `ambiguous` (and how many contain the right book), `not_found`, unreadable spines;
  the missed books and the wrong matches one by one;
- vision calls, input/output tokens, model time, fallback use. The cost in money is read in the
  Gateway's usage, not computed here.

## Sweep

`--sweep` scores the photos with a grid of thresholds (`src/sweep.ts`), on the answers and
catalogue hits fetched once: first the `matched` thresholds (keeps the settings with precision
≥ 95 %, picks the one matching the most books right), then the `ambiguous` thresholds on top of it
(picks the best recall). Ties go to the setting closest to the current defaults. The chosen
thresholds go into `packages/shared/src/scan-matching.ts` only after the held-out check.

## Measuring a catalogue before it is online

`EVAL_EXTRA_MEILI_URL` and `EVAL_EXTRA_MEILI_KEY` (environment) add the works only the BnF
describes (`BNF…W`) from a second catalogue, the local one for instance, to the production
results, ranked together by ranking score. It measures the scan as it will be once
`pnpm ingest bnf-push` has sent them online.
