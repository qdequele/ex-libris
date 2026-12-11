# Ex-libris

Read `docs/BRIEF.md` (product brief) and `docs/ROADMAP.md` (progress, decisions, open questions)
before starting a phase. Update the roadmap when a decision is taken or a phase criterion is met.

- pnpm 12 workspace: `apps/mobile` (Expo SDK 58), `packages/shared` (source-only TS, relative
  imports keep the `.ts` extension so Deno can load it), `scripts/ingest-openlibrary`, `supabase`.
- Work (`ol_work_id`) / edition (ISBN) / copy (physical book) are three different things. Reads and
  reviews attach to works; loans, gifts, provenance and location attach to copies.
- Code, identifiers and commits in English. User-facing strings in French, in
  `apps/mobile/src/strings.ts`.
- No secret in the app. The only Meilisearch key it may hold is search-only.
- Local services: Meilisearch on port 7711 (`pnpm meili:up`), Supabase via `supabase start`.
  Port 8081 is often taken by another project on this machine: start Metro with `--port 8090`.
- Before finishing: `pnpm typecheck && pnpm lint && pnpm test && pnpm format:check`.
