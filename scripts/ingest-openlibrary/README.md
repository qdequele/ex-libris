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
| `refresh [--dry-run\|--baseline\|--full] [--skip-download] [--allow-deletes]`          | Everything a monthly update needs, then sends only the new and changed documents and deletes those that are gone (see Monthly refresh).                                                                                                                                                                                                                                                                                                                                                                       | Each step does; the push has its own checkpoint.                                                                                     |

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

`--fields thema,dewey,lcc` refreshes derived fields without resending whole documents: each line
holds `key` and those fields, sent as a partial update (`PUT /documents`, the other fields stay),
and only the rows where one of them has a value are sent. A partial update creates a document
whose key is missing, with only these fields: use it on an index that already holds the same
keys. It has its own checkpoint (the field list is part of the key).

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

## BnF editions

Open Library lacks many French editions. The [data.bnf.fr dumps](https://api.bnf.fr/fr/dumps-de-databnffr)
(Licence Ouverte, the source must be credited) describe what the BnF received through legal
deposit; four more commands add the editions whose ISBN the catalogue does not have.

```sh
pnpm ingest bnf-download   # 5 archives, ~5.1 GB, into data/bnf/
pnpm ingest bnf-build      # needs data/build/editions.parquet (pnpm ingest build)
pnpm ingest bnf-authors    # the author names the dumps lack, then bnf-build again
pnpm ingest bnf-push       # same options as push
```

- `bnf-download` fetches the N-Triples archives of editions, contributions, persons, elementary
  persons and organisations from the BnF's file-sharing page (a form post per file; no resume: an
  interrupted file starts again).
- `bnf-build` first filters each archive into `data/bnf/<kind>.nt`, keeping the few properties it
  reads (title, ISBN, EAN, year, publisher, language, author, names): 55 GB of triples become
  9 GB. Skipped when the filtered file is newer than its archive. Then, in
  `data/build/bnf-staging.duckdb`: one row per BnF record with a valid ISBN; records with an ISBN
  already in `editions.parquet` are dropped; reprints sharing the same ISBNs are reduced to the most
  recent.
- **Works.** An edition is attached to an Open Library work when the title (before `:`) and one
  author are the same once lowercased and stripped of accents and punctuation; with several
  candidates, the most-edited work wins. The others get a work only the BnF describes, shared by
  the editions with the same title and the same author. Its id is `BNF` + 16 hexadecimal digits +
  `W` (`WORK_ID_REGEX` in `packages/shared`): the start of the MD5 of the normalised title and the
  ARK name of the author's record (the smallest when there are several), so the same book keeps
  its id from one build to the next, whatever happens to the author's name. Without an author the
  publisher stands in (the yearly editions of a guide are one work); with neither, the edition is
  a work alone.
- `bnf-authors` asks the BnF catalogue's [SRU API](https://api.bnf.fr/fr/api-sru-catalogue-general)
  for the authors the dumps do not name: data.bnf.fr only publishes the authors it has a page for,
  and a third of the new editions name another. 100 authority records per request, five requests
  in flight, about 80 authors a second. The names go to `data/bnf/catalogue_persons.nt`, shaped like
  the persons dump; an interrupted run resumes. It reads the tables of the last `bnf-build`, and
  `bnf-build` must run again to use the names.
- Output: `data/build/bnf-editions.parquet`, documents shaped like the catalogue's: key `BNF` +
  ARK name of the record, `edition_id` null. In an Open Library work, the work's authors,
  popularity, best cover and categories (`thema`, `dewey`, `lcc`); in a BnF work, the work's
  fullest list of authors, no cover, the popularity of an Open Library work with as many editions,
  and no category: the editions dump has no Dewey, only RAMEAU subjects (French headings the
  Thema tables do not read).
- `bnf-push` sends `bnf-editions.parquet` with the same checkpoint file as `push`. A rebuilt file
  is sent whole again: documents are replaced by key.

A work may change id between two builds: when Open Library gains the work, its BnF editions move
to the Open Library id; when a first author's record is merged with another at the BnF. Copies
already in a library keep the old id and their snapshot (title, authors, cover); nothing redirects
them yet.

Measured on 2026-12-13 (dumps of 2026-12-07, catalogue of 51.6 M documents): extraction 5 min 30,
build 1 min, author names 50 min (227,232 authors asked, 118 unknown to the catalogue), push of
the 1,905,889 documents to a local Meilisearch 1 to 3 min, push of 183,713 documents to the online
instance 21 min.

|                                     |                                              |
| ----------------------------------- | -------------------------------------------- |
| BnF records with a valid ISBN       | 4,053,430                                    |
| already in the catalogue            | 2,117,526                                    |
| new editions (one per set of ISBNs) | 1,905,889                                    |
| in an Open Library work             | 198,018 (133,988 works, 203,388 ISBNs)       |
| in a work only the BnF describes    | 1,707,871 (1,530,209 works, 1,754,796 ISBNs) |
| of which without an author name     | 264,713 (the record names no author)         |

## Weekly BnF update

```sh
pnpm ingest:cloud bnf-update --dry-run            # what would be added, nothing sent
pnpm ingest:cloud bnf-update                      # the last 14 days
pnpm ingest:cloud bnf-update --since 2026-10-26   # catch up from a date
```

`bnf-update` adds the books the BnF has catalogued lately without the dumps or a build: it reads
the records created **or changed** since `--since` from the BnF catalogue's SRU API, and asks the
index what it already holds. `.github/workflows/bnf-weekly.yml` runs it every Monday.

- **Changed, not only created**: the BnF opens a record when a book is announced, and adds the ISBN
  or links the author's record weeks later.
- **Known books**: a record whose key is in the index only completes its own document (title,
  publisher, year, and the authors when the work has this one edition); it never moves to another
  work, since copies in libraries point to it. A record whose ISBN is in the index under another
  key is skipped.
- **New books** follow the rules of `bnf-build`: the Open Library work with the same title and
  author, else a work only the BnF describes, with the same id as the build would give. An author the
  BnF has not linked yet counts by name.
- **No state**: a run reads 14 days, so one missed week is caught up by the next run. After a
  longer gap, pass `--since`.
- `bnf_dump_date`, the date the Licence Ouverte asks to credit, is the record's last change.
- The run stops before sending anything when the API returns no record or loses more than 1% of them.

It searches the index, which the backend key may not do: with that key in `MEILI_ADMIN_KEY`, put
the search key in `MEILI_SEARCH_KEY`.

A normal week is some 4,000 to 6,000 changed records. Allow about ten minutes for
14 days, and much longer for a catch-up from an old date. Limit: the reference of
`refresh` does not know these documents. A full refresh replaces those the new dump describes,
but does not delete one whose ISBN Open Library has gained meanwhile: that edition is then
there twice.

## Monthly refresh

```sh
pnpm ingest:cloud refresh --dry-run   # what would change, nothing sent
pnpm ingest:cloud refresh             # download, rebuild, send the difference
```

`refresh` chains everything a new month needs: `download` (Open Library), `bnf-download`,
`build`, `bnf-build`, `bnf-authors` (only the authors not asked yet) and a second `bnf-build` when
it found names. Every step skips what is already up to date, so a rerun after a failure is cheap.

It then compares the documents (`editions.parquet` then `bnf-editions.parquet`) with the
**reference** of the target, `data/build/refresh-<hash of URL and index>.parquet`: the key and an
MD5 of every document last sent there. New and changed documents are sent whole (`push`, its own
checkpoint `refresh-<…>-push.json`), keys that disappeared are deleted, and only then is the
reference replaced. A rerun with the same documents reuses the plan and resumes the push: the plan
is keyed by a fingerprint of the content, not by file dates.

Guards, all before anything is sent:

- duplicate keys, or a key or work id that `BOOK_KEY_REGEX` / `WORK_ID_REGEX` reject, stop the
  run. A new id form needs an app build first, installed before the documents go online;
- deleting more than 2% of the reference stops the run unless `--allow-deletes`;
- without a reference the run stops: `--baseline` records the current documents as what the index
  already holds (nothing sent), `--full` sends everything.

Other options: `--skip-download` (rebuild from the dumps on disk), `--index`, `--batch-size`,
`--max-pending`, `--memory-limit`, `--threads`. Old dumps stay in `data/openlibrary/` (17.6 GB a
month): delete the previous month's files once a refresh has succeeded.

Measured on 2026-12-13 against a throwaway local index, with the real data: hashing the
53,509,168 documents and planning take about a minute and a half when the dumps have not changed.

## Tests

`pnpm --filter @exlibris/ingest-openlibrary test` (no network): ISBN and year macros against their
TypeScript references, argument parsing, resume decisions, settings diff, and a build of tiny
fixture dumps whose parquet rows are asserted exactly. `src/bnf/bnf.test.ts` does the same for the
BnF commands: share page parsing, the line filter, the SQL macros, the catalogue's authority
records and a build from fixture triples.
