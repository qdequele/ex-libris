# @exlibris/ingest-openlibrary

Builds the world catalogue index `exlibris_editions` from the [Open Library dumps](https://openlibrary.org/developers/dumps):
**one document per Open Library work**, matching `BookDocSchema` (`packages/shared/src/book.ts`).

```sh
pnpm ingest download            # ~17.6 GB of .gz into data/openlibrary/
pnpm ingest build               # DuckDB → data/build/editions.parquet
pnpm ingest setup               # indexes, settings, Edge Functions keys
pnpm ingest push --limit 500000 # the 500k most-edited works
pnpm ingest all                 # the four steps above
pnpm ingest --help
```

Run from the repository root (`pnpm ingest …`) or from this directory (`pnpm cli …`). `MEILI_URL`
and `MEILI_ADMIN_KEY` come from the root `.env`.

## Commands

| Command                                                                                | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Resumes                                                                                                                              |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `download [--date YYYY-MM-DD\|latest]`                                                 | Follows the redirect of `openlibrary.org/data/ol_dump_{authors,works,editions}_latest.txt.gz` to the dated file on archive.org and downloads it to `data/openlibrary/ol_dump_<kind>_<date>.txt.gz`.                                                                                                                                                                                                                                                                                                           | A file whose size equals the remote `Content-Length` is skipped; a shorter one is continued with an HTTP Range request (5 attempts). |
| `build [--force] [--memory-limit 12GB] [--threads n]`                                  | Transforms the three dumps of the latest date present on disk (or `--date`) into `data/build/editions.parquet`, ordered by `editions_count DESC, id`. Prints row counts, timings and final statistics.                                                                                                                                                                                                                                                                                                        | Per step, see below.                                                                                                                 |
| `setup [--index exlibris_editions]`                                                    | Creates the catalogue index and `exlibris_library` (primary key `id`) if missing, applies `BOOKS_SETTINGS` and `LIBRARY_SETTINGS` (only what differs), creates or reuses the backend key and the tenant-token parent key, deletes the Phase 0 app search key, prints the URL and the key values.                                                                                                                                                                                                              | Idempotent.                                                                                                                          |
| `push [--index exlibris_editions] [--limit N] [--batch-size 10000] [--max-pending 64]` | Streams the parquet file in order and adds the documents in batches (also cut at 20 MB, below Meilisearch Cloud's request size limit). While Meilisearch indexes, the command keeps up to `--max-pending` batches waiting in its queue, so its auto-batching merges them into one large indexing batch each time; every task must end `succeeded`, otherwise the command stops with Meilisearch's error. The first batch is validated document by document against `BookDocSchema`, then one document in 500. | Checkpoint below.                                                                                                                    |
| `all`                                                                                  | `download`, `build`, `setup`, `push` (all options apply).                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Each part does.                                                                                                                      |

`--data-dir <path>` (or `OL_DATA_DIR`) replaces `<repo>/data` everywhere, e.g. to build from samples.

## Build stages

A persistent DuckDB database, `data/build/staging.duckdb`, holds one table per step:

1. `authors` — `/type/author` rows: key → trimmed name.
2. `works` — `/type/work` rows: id, title, subtitle, author keys (`{"author": {"key": …}}` or
   `{"author": "…"}`), year of `first_publish_date`, first positive cover, first 20 trimmed subjects, the
   work's own Dewey number and call number (`dewey_number`, `lc_classifications`).
3. `editions` — `/type/edition` rows: edition id, first entry of `works[]`, raw `isbn_13` +
   `isbn_10`, language codes, year of `publish_date`, first positive cover, first publisher (as
   written and lowercased), title and subtitle, first Dewey number and call number
   (`dewey_decimal_class`, `lc_classifications`). The longest step (single gzip stream).
4. `known_publishers` — publishers with at least 500 editions, print-on-demand and placeholder
   names excluded.
5. `work_editions` — editions grouped per work: count, smallest year, ISBNs normalised to ISBN-13
   (`ol_isbn13`, the SQL twin of `normalizeIsbn`, tested for equivalence) deduplicated, sorted and
   capped at 3000, languages by frequency, best cover (French edition, known publisher, most recent).
6. `author_names` — author names of each work, in the work's order, unresolved ones dropped.
7. `work_classes` — the classification of each work that has any signal: the Dewey number and
   the Library of Congress call number its editions carry most often (else the work record's
   own), normalised (`843.914`, `PQ2603`), and `thema`, up to 3 Thema codes derived from them and
   from the work's subjects. The mapping lives in `packages/shared/src/thema.ts`; the macros of
   `classification.ts` are its SQL twin, tested for equivalence.
8. `documents` — one row per work: joins works, editions, author names and classes and skips works
   without a title. The join runs in 8 hash slices: a hash join carrying list columns does not
   spill to disk, and 40 M works in one statement exhaust the memory limit.
9. `edition_documents` — the catalogue: one document per edition with an ISBN, one per work
   without any (its best edition), and one per work without editions. Each carries the work's id,
   authors, edition count and classification, and an `edition_score` (French, cover, known publisher, year) that
   picks the edition shown when the search keeps one hit per work. Same 8 slices.
10. `export` — computes the work's `popularity = ln(1 + editions_count) / ln(1 + max)` rounded to 4
    decimals, sorts by `editions_count DESC, id, edition_score DESC` and writes `editions.parquet`
    (zstd) through a temporary file.

Only the needed JSON fields are extracted while reading. Rows of other types (`/type/redirect`,
`/type/delete`…) are ignored. Lines of up to 64 MB are accepted; malformed lines (wrong column
count, too long) are skipped and reported, rows whose JSON does not parse are skipped.

**Resume**: each step records a signature (its SQL, the size and mtime of the dump it reads, the
signatures of the steps it depends on). A step whose table exists with the same signature is
skipped, so an interrupted build restarts at the failed step and a new `works` dump only rebuilds
`works` and `export`. `--force` rebuilds everything. A truncated `.gz` (download still running)
fails with `Unexpected end of GZIP stream`.

DuckDB settings: `memory_limit` (half the RAM unless `--memory-limit`), `temp_directory =
data/build/tmp` (spill), `preserve_insertion_order = false`.

## Push checkpoint

`data/build/push-state.json` stores, per Meilisearch URL + index + parquet identity (size and
mtime), the number of documents whose task has succeeded. A rerun starts after them; a rebuilt
parquet or another instance or index starts from zero. Documents are keyed by work id and
additions replace, so resending a batch that was enqueued but not confirmed is harmless.
`--limit N` pushes the first N rows of the file, i.e. the N most-edited works, and can be raised
later to continue.

## Durations and disk use

Measured on this MacBook (12 cores, 32 GB) with the head of the 2026-11-30 dumps:

- gzip reader alone: ~660,000 editions lines/s (2.4 M lines, 540 MB of `.gz`, 3.7 s);
- `editions` step: ~560,000 rows/s, `works` ~780,000 rows/s, `authors` ~1.2 M rows/s;
- `push` to the local Meilisearch: ~16,000–40,000 documents/s on small documents.

Extrapolated to the full dumps (~15 M authors, ~41 M works, ~57 M editions): the read steps take
about 3 minutes, the aggregation and export a few minutes more; plan for **10–30 minutes** for a
full build (not measured yet: the dumps were still downloading). Peak RSS ~3.5 GB on the sample.

Disk: the dumps take 17.6 GB. `data/build` peaks at roughly **8–12 GB** (staging database ~7 GB,
`editions.parquet` ~1.5 GB, DuckDB spill files in `data/build/tmp`); budget 20 GB. After a successful
push, `staging.duckdb` can be deleted (the next build then runs every step).

Pushing ~40 M documents takes hours and the index needs tens of GB on the Meilisearch side; use
`--limit` to load the most useful part first.

## The remote instance

The root `.env` targets the local Meilisearch. Put the remote instance's URL and master key in
the root `.env.local` (git-ignored, same two variables) and use `ingest:cloud`:

```sh
pnpm ingest:cloud setup
pnpm ingest:cloud push --limit 500000
```

`setup` needs the master key: it creates two keys with fixed uids (`MEILI_KEYS` in
`packages/shared/src/meili.ts`), both limited to the `exlibris_*` indexes (the instance is shared
with other projects):

- `MEILI_BACKEND_KEY`: documents, indexes, settings and tasks; used by the Edge Functions instead
  of the master key.
- `MEILI_TENANT_PARENT_KEY`: search only; signs the tenant tokens of the `search-token` function.

A key's value is derived from the instance's master key and its uid, so `setup` prints the values
to set as Edge Functions secrets for that instance (see `supabase/README.md`). The app holds no
key any more: the Phase 0 search key is deleted by `setup`. The checkpoint is keyed by URL, so
pushes to different instances do not interfere.

## Tests

`pnpm --filter @exlibris/ingest-openlibrary test` (no network): ISBN and year macros against their
TypeScript references, argument parsing, resume decisions, settings diff, and a build of tiny
fixture dumps whose parquet rows are asserted exactly.
