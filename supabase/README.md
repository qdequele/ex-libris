# Supabase backend

Postgres schema, RLS, RPCs, Auth configuration and the Edge Functions of Ex-libris. The product
rules (work / edition / copy, households, managed profiles) are in `docs/BRIEF.md`.

```
config.jsonc          local stack configuration (Auth, functions)
migrations/           schema, RLS, RPCs, library sync (outbox + triggers)
seed.sql              local-only settings: Vault secrets of the sync trigger
templates/otp.html    sign-in email carrying the 6-digit code
functions/            Edge Functions (Deno): search-token, isbn-lookup, sync-library, scan-shelf,
                      photo-search, notify, _shared/
tests/database/       pgTAP tests (`supabase test db`)
tests/functions/      function unit tests (`pnpm test`) and integration tests (`pnpm test:functions`)
```

## Local run

```sh
pnpm meili:up                                   # Meilisearch on :7711
pnpm ingest setup                               # indexes, settings, backend and tenant-parent keys
cp supabase/functions/.env.example supabase/functions/.env
supabase start                                  # Postgres, Auth, REST, Studio, Mailpit, Edge Functions
```

`supabase start` serves the Edge Functions too (they reload on save; a newly imported file of
`packages/shared` needs a restart: `supabase stop && supabase start`). `supabase functions serve`
is only needed to see their logs in a terminal. `supabase db reset` re-applies the migrations and
`seed.sql` (it deletes every local user).

| Service   | URL                                                     |
| --------- | ------------------------------------------------------- |
| API       | http://127.0.0.1:54321                                  |
| Functions | http://127.0.0.1:54321/functions/v1/<name>              |
| Studio    | http://127.0.0.1:54323                                  |
| Mailpit   | http://127.0.0.1:54324 (sign-in codes)                  |
| Postgres  | postgresql://postgres:postgres@127.0.0.1:54322/postgres |

`supabase status` prints the local keys. The app uses the publishable (anon) key only.

### Tests

```sh
supabase test db        # pgTAP: schema, sign-up, RLS isolation, read rules, sync outbox, hardening
pnpm test               # includes the function unit tests (mocked network, no stack)
pnpm test:functions     # integration: needs the stack, the functions .env and Meilisearch
```

The integration tests create throwaway users through the local admin API, read keys from
`supabase status` and `functions/.env`, and refuse to run against anything but `127.0.0.1`. They
add and remove one synthetic document (`OL999999990M`) in `exlibris_editions`.

`supabase/` is a pnpm workspace package (`@exlibris/supabase`) only for these tests and for `tsc`;
the functions themselves run on Deno. `types/deno.d.ts` declares the few Deno APIs used so `tsc`
can check the entry points.

## Environment variables

Edge Functions (`supabase/functions/.env` locally, `supabase secrets set` on a hosted project):

| Variable                  | Used by                    | Local value                           |
| ------------------------- | -------------------------- | ------------------------------------- |
| `MEILI_URL`               | isbn-lookup, sync-library  | `http://host.docker.internal:7711`    |
| `MEILI_PUBLIC_URL`        | search-token (sent to app) | `http://localhost:7711`               |
| `MEILI_BACKEND_KEY`       | isbn-lookup, sync-library  | printed by `pnpm ingest setup`        |
| `MEILI_TENANT_PARENT_KEY` | search-token               | printed by `pnpm ingest setup`        |
| `SYNC_LIBRARY_SECRET`     | sync-library, notify       | `exlibris-local-dev-sync-secret`      |
| `EXPO_ACCESS_TOKEN`       | notify (optional)          | unset                                 |
| `OPENLIBRARY_URL`         | isbn-lookup (optional)     | `https://openlibrary.org`             |
| `GOOGLE_BOOKS_URL`        | isbn-lookup (optional)     | `https://www.googleapis.com/books/v1` |
| `GOOGLE_BOOKS_API_KEY`    | isbn-lookup (optional)     | unset                                 |

`SUPABASE_URL`, `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` are injected by the runtime.
The local Meilisearch keys are derived from the development master key of `docker-compose.yml`,
so `.env.example` can hold them; on any other instance run `pnpm ingest setup` against it and use
the values it prints. The master key is never used by the functions.

Auth (shell environment of `supabase start`, or the dashboard on a hosted project):

| Variable                              | Purpose                                                                     |
| ------------------------------------- | --------------------------------------------------------------------------- |
| `SUPABASE_AUTH_EXTERNAL_APPLE_SECRET` | Apple OAuth secret, only for the web flow; the native flow works without it |

The app (`apps/mobile/.env.local`, see its `.env.example`): `EXPO_PUBLIC_SUPABASE_URL`
(`http://127.0.0.1:54321`) and `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY` (the publishable key of
`supabase status`). It holds no
Meilisearch key: it gets the Meilisearch URL and a tenant token from `search-token`.

## Auth

- **Email code.** `supabase.auth.signInWithOtp({ email })` (sign-up allowed), then
  `supabase.auth.verifyOtp({ email, token, type: 'email' })` with the 6-digit code. The email
  (`templates/otp.html`, French) carries only `{{ .Token }}`: no link, no deep link. Locally the
  mail lands in Mailpit.
- **Sign in with Apple** (native): `supabase.auth.signInWithIdToken({ provider: 'apple', token:
identityToken, nonce })`. `client_id` in `config.jsonc` is the bundle id
  `com.qdequele.exlibris`, the audience of the id token. On a hosted project, enable Apple in the
  dashboard with the same client id (add the Services ID too if a web flow is added later, with
  `SUPABASE_AUTH_EXTERNAL_APPLE_SECRET`). Apple sign-in cannot be tested on the local stack.
- **First sign-in.** The `on_auth_user_created` trigger creates the profile (display name from
  the metadata `display_name`, `full_name` or `name`, else the email's local part), a household
  "Bibliothèque de <name>", the owner member and sets it as the active household. The app reads
  everything with `rpc('get_my_context')`.
- **Confirmations** are on (`enable_confirmations`): a new address's first `signInWithOtp` sends
  the `confirmation` template, which carries the same 6-digit code, and `verifyOtp` with
  `type: 'email'` confirms it. Nobody can register someone else's address with a password before
  its owner signs in. Passwords are not used by the app; their minimum length is 12.
- **Account deletion.** Deleting a user deletes their profile and member rows; a household left
  without any member with an account is deleted with its managed profiles, copies and custom
  books, and the copy deletions reach `exlibris_library` through the outbox.

## Library search and sync

Copies, reads and reviews live in Postgres; `exlibris_library` in Meilisearch is a projection
built by `private.library_document_rows(copy_ids)`: one owner document per copy (`id` = `copy_id`
= the copy, `doc_kind` `owner`), plus one borrower document while the copy is lent to a library
(`id` = the loan, `copy_id` = the copy, `doc_kind` `borrower`, `borrower_household_id`; book and
loan fields only: no `household_id`, `location`, read arrays, `rating_avg` or `borrower_name`).
`LibraryDocSchema` describes both; the app reads the copy id as `doc.copy_id ?? doc.id`.

Signed-in users write `copies`, `custom_books`, `reads`, `reviews`, `households` (name) and
`profiles` through column grants: ids, timestamps, `created_by` and the member and work of a
status or review are server-owned (defaults, triggers, RPCs). A column added later to one of these
tables needs its own `grant insert (…)`/`grant update (…)` to be writable by the app. Authors
arrays are one-dimensional without nulls (at most 50 of 300 characters), timestamps finite. A
`private` review is only readable by who can act as its member and does not count in
`rating_avg`.

1. Triggers on `copies`, `reads`, `reviews` and `household_members` add the affected copy ids to
   `private.library_outbox`.
2. A statement trigger posts once per transaction, through `pg_net` (after commit), to
   `sync-library` with the URL and secret stored in Vault (`library_sync_url`,
   `library_sync_secret`, created by `seed.sql` locally).
3. `sync-library` claims a batch (`sync_library_claim`: a lease, serialised by an advisory lock,
   so overlapping drains never take the same copy), rebuilds the documents from the current
   state, deletes the batch's borrower documents (filter `copy_id IN [...] AND doc_kind =
"borrower"`, so a returned, given or deleted copy loses its own), upserts the current
   documents, deletes the copies that no longer exist, waits for the Meilisearch tasks
   and acknowledges (`sync_library_ack`). A failed batch is not acknowledged and is claimed again
   when its lease expires. Rebuilding from the current state makes every drain idempotent.
   Documents are built per copy (`sync_library_documents`) and validated one by one: a copy
   whose document cannot be built or does not match `LibraryDocSchema` is moved to
   `private.library_outbox_dead` (`sync_library_dead_letter`, with an error code, never content)
   and the rest of the batch goes through. A later change of that copy enqueues it again.
   Inspect them with `select * from private.library_outbox_dead order by id desc;`. A `pg_cron`
   job (`exlibris_library_sync_retry`, every minute) wakes the drain while the outbox holds rows
   not under a live lease, so a batch that failed (Meilisearch down) is retried without waiting
   for another write. The migration skips the job when `pg_cron` is not available
   (`select * from cron.job;` shows whether it exists).
4. The app may call `sync-library` itself after a write: with its user token the function drains,
   then waits until nothing is pending for the user's households (`wait`, default true, ~10 s
   budget), so a search right after sees the write.

Search: the app calls `search-token`, which returns a Meilisearch tenant token (HS256, signed
with the tenant parent key, ten minutes: a member removed from a library stops searching it soon
after) whose rules allow `exlibris_editions` and `exlibris_library`
restricted to `household_id IN [<the caller's households>] OR borrower_household_id IN [<same>]`:
the owner documents of the caller's copies and the borrower documents of the copies lent to their
libraries (`borrower_household_id` is only on borrower documents). The households are read with
the caller's JWT, never from the request. `copy_id` and `doc_kind` must be filterable
(`LIBRARY_SETTINGS`, `pnpm ingest setup`) before the sync runs: the drain deletes by filter.

## Sharing, loans and notifications (Phase 3)

Migrations `20261211170000_phase3_households_invites.sql`, `…170100_phase3_loans.sql` and
`…170200_phase3_notifications.sql`; their header comments list the RPCs and error codes. The zod
schemas of every result are in `packages/shared/src` (`invites.ts`, `loans.ts`,
`notifications.ts`, `household.ts`, `rpc-errors.ts`).

- Libraries: any member invites (`create_household_invite`); the owner removes members, transfers
  the ownership and deletes the library. One owner per library (partial unique index); the
  owner's account deleted, the oldest remaining member with an account becomes the owner. Leaving
  or losing one's last library creates a fresh default one (`private.ensure_active_household`).
  A member who leaves or is removed: their pending loans / gifts from that library are cancelled
  and their pending invites for it revoked; the active loans they created stay with the library
  (lender-side notifications go to its owner).
- Copies change library only through `move_copy(p_copy_id, p_household_id)` (both libraries of
  the caller, copy at home without open loan; a `moved` copy event). `copies.household_id` is not
  writable by the app.
- Invitations: a 48-hex token for links (`exlibris://invite/{token}`) and a 10-character code
  (`ABCDEFGHJKMNPQRSTUVWXYZ23456789`). Single use, 14 days, revocable. Ten unknown tokens or codes
  in 15 minutes block a user's lookups (`PT429`, serialised per user). `preview_invite` and
  `accept_invite` refuse a read-only transaction (`read_only_transaction`, 25006 → 405): call
  them with POST.
- Loans and gifts attach to a copy; one open (pending or active) loan per copy. `copies.status`
  is server-owned (RPCs only). An active loan lets the borrower read the copy through
  `borrowed_copy(p_copy_id)` (book, lending library and lender names, the loan; never the
  `copies` row or its location), `my_loans`, `copy_provenance`, and its covers in Storage under
  the lending library's folder; an accepted gift moves the copy (and a copy of its custom book,
  whose `origin_household_id` keeps its visuals readable). Storage paths written by the app into
  `custom_books.cover_path` / `spine_crop_path` or `copies.cover_url_snapshot` must be under the
  row's own library folder (`invalid_storage_path`).
  `copy_events` is written by triggers with the names of the time.
- Loan changes, library renames and display-name changes queue the affected copies in the library
  outbox, for the lender's and the borrower's libraries.
- Notifications: triggers insert rows in `public.notifications`; a statement trigger wakes the
  `notify` function (URL from Vault `notify_url`, else `library_sync_url` with `sync-library`
  replaced by `notify`; secret `library_sync_secret`). `notify` claims pending rows
  (`notify_claim`, which counts the attempt; a row claimed 5 times without an answer is
  `failed`), sends them to `https://exp.host/--/api/v2/push/send` (at most 100 messages per
  request, a notification's devices in one request) and reports each request at once
  (`notify_ack`): sent, failed, retried later (Expo unreachable, `MessageRateExceeded`,
  `InvalidCredentials`), released (not attempted within the call's 40 s budget), and device
  tokens Expo answered `DeviceNotRegistered` for, which are deleted. A malformed row is reported
  failed on its own. Push receipts are not polled. At most 10 push tokens per user (the oldest
  are dropped). pg_cron jobs: `exlibris_notify_retry` (every minute while rows are pending) and
  `exlibris_return_reminders` (08:00 UTC: due tomorrow to the borrower; overdue to the borrower
  and the lender side, once then weekly, by `last_reminder_on`).

## Social (Phase 4)

Migrations `20261211190000_phase4_friends.sql`, `…190100_phase4_visibility_reviews.sql` and
`…190200_phase4_borrow_requests.sql`, then the security review fixes `…200000_phase4_fix_snapshots_covers.sql`,
`…200100_phase4_fix_borrow_requests.sql` and `…200200_phase4_fix_people.sql`, and the re-check
fixes `…200300_phase4_fix_loan_covers.sql` to `…200700_phase4_fix_remove_friend_cancel.sql`; their
header comments list the RPCs and error codes. Zod schemas in `packages/shared/src/household.ts` (Phase
4 section), `loans.ts` (statuses `requested`, `expired`), `notifications.ts` (`friend_request`,
`friend_accepted`, `loan_requested`).

- Friends by name: `search_people(p_query)` (at least 3 letters after trimming and removing
  accents, digits and signs do not count, at most 50 characters; a word of the display name
  starts with it, accents and case ignored, 20 at most; `user_id`, `display_name`, `avatar_url`,
  `relation`; a trigram index on `private.search_text(display_name)` serves it). A person with
  `profiles.discoverable = false` (`update_my_profile(p_discoverable)`) is found by their friends
  only. Requests: `send_friend_request`, `respond_to_friend_request`, `cancel_friend_request`,
  `my_friend_requests`; a declined request cannot be resent for 30 days, a withdrawn one
  (`cancel_friend_request`, or `remove_friend` on my own pending request) for 24 hours
  (`too_many_attempts`), and a person is notified of requests from the same asker at most 3
  times in 30 days (later requests are created without notification).
  Throttles in `private.rate_events`: 60 searches per 10 minutes, 20 friend requests and 20
  borrow requests per day (`too_many_attempts`, PT429). These RPCs write: call them with POST
  (`read_only_transaction`, 405, on GET).
- What friends see. A library (`households.friends_visibility`, owner only through
  `set_household_friends_visibility`, default `friends`; libraries with a member whose
  `library_visibility` was `private` were migrated to `private`) is visible to the friends of its
  account members. A person's reads and reviews (`profiles.library_visibility`: `friends` /
  `public` shared, `private` not) are visible to their friends; managed profiles' never.

  | Friend can see                                                               | Friend never sees                                                            |
  | ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
  | Library name, copy counts (`friend_libraries`)                               | Location, provenance, loans, borrowers                                       |
  | Per copy: title, authors, Open Library cover, work key, `available` / `lent` | Storage paths (custom covers, scans), any other cover URL (null)             |
  | The library's members who are their own friends                              | Other members' names, managed profiles                                       |
  | Works read and non-private reviews of a friend who shares (`friend_profile`) | Reading statuses of a library, children's reads and reviews, private reviews |
  | Their friends' reviews of a work (`work_reviews`)                            | `rating_avg` of another library                                              |

  Friends' copies are searched in Postgres (`friend_library_copies`, `ilike` on title and
  authors, paginated, 100 per page at most), not in Meilisearch: the tenant token still covers
  the caller's libraries and their borrowed copies only. Enough for libraries of a few thousand
  books; an index of friends' copies would be the next step.

- Covers shown outside the library (friends' copies, who has this book, review snapshots,
  `friend_profile`, loans): `private.public_cover` keeps `https://covers.openlibrary.org/…` URLs
  only (there is no public Storage bucket); anything else is null. The library's own copies keep
  their value. Loans store the filtered cover on every path (trigger on `loans`), so reading
  `loans` never gives a Storage path. A loan's JSON (`my_loans`, `lend_copy`,
  `respond_to_loan_request`, …) reads the copy's own cover (a custom cover's Storage path
  included, signed by the app) for the members of the lending library and, while the loan is
  `active`, for the borrower and their library (who also get it from `borrowed_copy`, as in
  Phase 3); everyone else (requester, recipient of a pending offer, past borrower) gets the
  stored public cover.
- Reviews: `upsert_review` (rating 1–5 and/or comment ≤ 2000 characters, `p_private`), with a
  snapshot of the book (from a copy of the member's own libraries, else the arguments, never
  another library's copy); `delete_review`; `work_reviews(p_work_key)` = my libraries' reviews +
  one per friend. The RPCs are the only way to write `reviews`: `authenticated` has no INSERT,
  UPDATE or DELETE on the table. `friend_profile` names works from libraries the caller sees
  (visible as a friend's, or shared) only; a review of a catalogue work otherwise falls back to
  its own snapshot only when the review's library (the reviewer's member row) is one of those
  (the snapshot comes from a copy whose title any member may edit); any other work stays
  unnamed (`title` null). `work_reviews` returns no book snapshot.
- Borrowing from a friend: `friends_with_work(p_work_key)` lists the copies of the work in the
  libraries I see as a friend's, with `availability`, `can_request` and my own open request;
  `request_loan(p_copy_id | p_household_id + p_work_key, p_note?, p_to_household_id?)` creates a
  loan `requested`, every account member of the owning library gets `loan_requested` (at most 3
  times per requester and library in 30 days; later requests are created without
  notification); one of
  them `respond_to_loan_request(p_loan_id, p_accept, p_due_date?)` (accepted: `active`, they are
  the lender, the borrower gets `loan_accepted`; declined: `loan_declined`); the borrower may
  `cancel_loan_request`. A request does not block the copy: several friends may ask for it, one
  open request each (asking again returns mine). Accepting re-checks, with the copy row locked,
  that the copy is at home without pending offer or active loan. The other requests are declined
  (`loan_declined`, no cooldown) when the library accepts one, lends, offers, gives, moves or
  deletes the copy. A member's decline blocks the same person from asking that library for that
  book (any of its copies, by copy id or work key) for 7 days (`request_cooldown`, PT429); a
  `cancel_loan_request` blocks it for 24 hours (`too_many_attempts`, PT429). `can_request` is
  false meanwhile, and while my request is open. Unanswered requests become `expired` after 14 days (pg_cron
  `exlibris_expire_loan_requests`, 07:30 UTC, no notification). Requests are `cancelled` (no
  notification) when they are no longer visible: unfriending, library made private, the friend
  through whom it was visible leaving it, the requester joining it, the requester's account
  deleted. Active loans survive.
- Account deletion (BEFORE DELETE on `auth.users`): the user's open requests and the pending
  offers and gifts they made are cancelled, their unaccepted invites revoked.
- Accepted trade-off (security review, no change): `register_push_token` moves an Expo push
  token already registered by another account to the caller. That is what a phone signed out of
  one account and into another needs: the previous account must stop receiving that phone's
  notifications. The cost: someone who obtains another phone's token (no RPC or table exposes
  it) could make that phone receive their notifications instead of its owner's, until the
  owner's app registers its token again.

## Shelf scan and photo search

Contracts (zod) in `packages/shared/src/scan.ts`; tiling in `scan-geometry.ts`; text read on the
phone in `scan-ocr.ts`; matching thresholds in `scan-matching.ts`; schema and RPCs in
`migrations/20261211160000_phase2_scan.sql` (`ocr_lines`: `20261212090000_scan_ocr_lines.sql`).

### A scan session, step by step

1. **Session**: insert `scan_sessions { id, household_id, location? }` (the app chooses the
   `id`; the status starts at `capturing`; a client may only set it to `cancelled` later).
2. **Each photo**: compute `computeTileGrid(width, height)` on the original photo. Insert
   `scan_photos { id, session_id, width: grid.width, height: grid.height, tiles: grid.tiles.map(t => t.rect) }`
   (`tiles: []` when the grid has none). The database sets `storage_path` to
   `{household_id}/{session_id}/{photo_id}.jpg` and the status to `uploaded`.
   On iOS the app first reads the photo with Apple's text recognition
   (`apps/mobile/modules/text-recognition`) and stores the lines in `ocr_lines`
   (`OcrLinesSchema` in `packages/shared/src/scan-ocr.ts`, at most 400). When the titles are big
   enough (`assessLegibility`), it sends the photo whole: `tiles: []`, one vision call on the full
   photo with the lines in the prompt. Otherwise it tiles as above, and each tile gets the lines
   that fall in it. `ocr_lines` null (Expo Go, Android, older app): tiles, no lines.
3. **Upload** to the private bucket `scans`: the full photo (≤ 2400 px long side) at
   `storage_path`, and tile `i` (cut from the original scaled by `grid.scale`, ≤ 1568 px) at
   `{household_id}/{session_id}/{photo_id}/tile-{i}.jpg` (`scanPhotoPath`, `scanTilePath`).
4. **Analyse**: `POST /functions/v1/scan-shelf { photoId }` → `202 { outcome: 'started', runId }`.
   The function claims the photo (`processing`), then in the background: vision on each tile (3 in
   flight), boxes mapped to the full photo, merge across tiles, matching against
   `exlibris_editions`, insert of the `scan_items`, duplicates across the session's photos
   (`duplicate_of_item_id`) and copies already owned (`existing_copy_id`), photo `done` (or
   `error` with `scan_photos.error`). The session goes to `review` when no photo waits.
5. **Progress**: subscribe to Realtime `postgres_changes` on `scan_photos` and `scan_items`
   (and `scan_sessions`) with the filter `session_id=eq.{id}`, or poll
   `scan_photos?session_id=eq.{id}` every 2 s as a fallback. RLS applies to Realtime.
6. **Retry**: call `scan-shelf` again. A photo in `error`, or stuck in `processing` for more than
   5 minutes, is re-run; `already_processing` / `already_done` answer 200 otherwise;
   `{ force: true }` re-runs a `done` photo. A re-run replaces the photo's unresolved items.
7. **Review**: the app may add a forgotten book with a plain insert into `scan_items`
   (`{ session_id, raw_title, raw_author }`; it becomes `source: 'manual'`).
8. **Commit**: `rpc('commit_scan_session', { p_session_id, p_location, p_decisions })` with
   decisions `{ item_id, action: 'accepted' | 'chose_candidate' | 'saved_custom' | 'skipped', … }`
   (`ScanDecisionSchema`). One transaction: copies (`added_via = 'scan_shelf'`), custom books
   (`source = 'scan'`), every other item `skipped`, session `completed`. Returns
   `{ sessionId, added, custom, skipped, alreadyOwned, unreadable }`; a second call returns the
   same summary and changes nothing.

Errors of the RPC (PostgREST `message`): `scan_session_not_found` / `scan_item_not_found` (404),
`photos_pending`, `session_cancelled`, `invalid_decision(s)`, `title_required`,
`invalid_storage_path` (400). Errors of the functions: `{ error: { code, message } }` with
`not_found` (404), `session_closed` (409), `invalid_request` / `invalid_image` (400),
`unauthorized` (401), `upstream_error` (502), `misconfigured` (500).

Each processing attempt is logged in `scan_photo_runs` (provider, model, fallback, vision calls,
tokens, latency, items, error), readable by the household.

### Photo search

Upload one image (≤ 1568 px) to `scans/{household_id}/search/{uuid}.jpg` (`photoSearchPath`) and
`POST /functions/v1/photo-search { path }`, or send `{ image: <base64>, mimeType }`. Synchronous
(a few seconds with a real model): per book read, the match or the candidates, and the copies of
those works in the caller's households with their location and status (`borrower` is null until
Phase 3). The uploaded image is deleted afterwards.

### Vision

`supabase/functions/_shared/vision/`: `VISION_PROVIDER=fixture` (local default, no key: a
canned shelf of 14 books from the catalogue, `packages/shared/src/scan-fixture.ts`) or
`openai-compatible` (the AI Gateway). The image goes inline as a base64 data URL (works with a
local stack, no expiry). On an error, timeout or invalid JSON the model is retried once, then
the fallback model is tried. Prompt: `_shared/vision/prompt.ts`.

| Variable                | Default                                 |
| ----------------------- | --------------------------------------- |
| `VISION_PROVIDER`       | `openai-compatible` (`.env`: `fixture`) |
| `VISION_API_KEY`        | required for `openai-compatible`        |
| `VISION_BASE_URL`       | `https://ai-gateway.meilisearch.com/v1` |
| `VISION_MODEL`          | `anthropic/claude-sonnet-5-5`           |
| `VISION_FALLBACK_MODEL` | `openai/gpt-5.5`                        |
| `VISION_TIMEOUT_MS`     | `60000` (per call)                      |
| `RESOLVE_MODEL`         | `anthropic/claude-opus-5-5` (`off`)     |

After the matching, `scan-shelf` sends the books it left ambiguous or not found to a text model
(the model in the loop, `_shared/scan/resolve.ts`, same key and base URL): it may run other
searches, then picks the work, or none. Sure picks are added without a question; "none" makes the
book not found, and a clearly read one is then added as a personal book by the app. A failure of
that step keeps the matching as it was. Off with the fixture provider, or `RESOLVE_MODEL=off`.

The functions search the catalogue with `MEILI_TENANT_PARENT_KEY` (the backend key has no
`search` action). Changing `functions/.env` needs `supabase stop && supabase start`.
Quality is measured with `pnpm eval:scan` (`scripts/eval-scan/README.md`).

## Deploying

Project `ex-libris` (`rkeairieorgvxzuvvfht`) was set up this way on 2026-12-11: migrations,
Vault secrets (`library_sync_url`, `library_sync_secret`, `notify_url`), function secrets pointing
at Cinemax, the six functions. Auth (step 4) was pushed the same day with `supabase config push` from a config that declares
only those Auth settings, so the local-only values of `config.jsonc` (site URL, pool sizes, e-mail
interval) stay off production. Apple accepts `com.qdequele.exlibris` and, for testing in Expo Go,
`host.exp.Exponent`: drop the latter before release. The vision secrets (`VISION_PROVIDER=openai-compatible`,
`VISION_API_KEY`) and migration `20261212090000` followed on 2026-12-12. Not done there yet: an SMTP server (Supabase's built-in sender only mails the project's team, a few times an hour). On a hosted
project:

1. Enable `pg_cron` (Database > Extensions) before `supabase db push`, so the hardening
   migration schedules the retry job (or schedule it afterwards with the `cron.schedule` call of
   `20261211151000_phase1_hardening.sql`). `supabase db push --remote` (migrations; without
   `--remote` the CLI targets the local database), then create the Vault
   secrets that `seed.sql` creates locally,
   with the hosted function URL:
   `select vault.create_secret('https://<ref>.supabase.co/functions/v1/sync-library', 'library_sync_url');`
   `select vault.create_secret('<random secret>', 'library_sync_secret');`
2. `pnpm ingest:cloud setup` against the production Meilisearch, then
   `supabase secrets set MEILI_URL=… MEILI_PUBLIC_URL=… MEILI_BACKEND_KEY=… MEILI_TENANT_PARENT_KEY=… SYNC_LIBRARY_SECRET=<same random secret>`.
3. `supabase functions deploy search-token isbn-lookup sync-library scan-shelf photo-search notify`
   (each function has its own `deno.json` import map pointing at `packages/shared`;
   `sync-library` and `notify` have `verify_jwt = false` in `config.jsonc`). `notify` uses the
   same secret as `sync-library`; set `EXPO_ACCESS_TOKEN` if push security is enabled on the
   Expo project.
4. Auth: enable the email provider with "Confirm email" on, the 6-digit code template
   (`templates/otp.html`) for both "Confirm signup" and "Magic Link", a minimum password length
   of 12, and Apple with client id `com.qdequele.exlibris`.

### Automatic deploys

`.github/workflows/deploy.yml` runs on every push to `main`, after the CI checks
(`ci.yml`, which it calls):

- **Backend**, when `supabase/` or `packages/shared/` changed: `supabase db push --remote`, then
  `supabase functions deploy` (every function). It does not set function secrets, Vault secrets
  or Auth settings: those stay manual, as above.
- **iOS app**, when `apps/mobile/` or `packages/shared/` changed, and only after the backend step
  succeeded or had nothing to do: `eas build --profile production --auto-submit --no-wait`. The
  build and the TestFlight upload then run on EAS (follow them on expo.dev). There is no
  over-the-air update: every app change ships as a new build.
- **By hand**: Actions > Deploy > Run workflow, with a box for each part.

One-time setup:

1. GitHub > Settings > Environments: create `production` (add yourself as required reviewer to
   approve each deploy). In it, the secrets `SUPABASE_ACCESS_TOKEN` (an access token from
   supabase.com/dashboard/account/tokens), `SUPABASE_DB_PASSWORD`, `EXPO_TOKEN` (expo.dev >
   Access tokens), and the variable `SUPABASE_PROJECT_REF` = `rkeairieorgvxzuvvfht`.
2. Expo: done on 2026-12-12. `eas init` linked `@qdequele/ex-libris` (`extra.eas.projectId` in
   `app.json`), and the `production` environment on expo.dev holds `EXPO_PUBLIC_SUPABASE_URL` and
   `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY` (`.env.local` is not uploaded to EAS).
3. Apple: create the app in App Store Connect (bundle id `com.qdequele.exlibris`), then run
   `eas build --platform ios --profile production --auto-submit` once from a terminal, which asks
   for the Apple account and stores the signing certificate and an App Store Connect API key on
   EAS. Later builds in CI reuse them.
