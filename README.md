# Ex-libris

iOS app to catalogue a personal library: search it, lend or give books, and browse friends'
libraries. Onboarding is built around photographing bookshelves and extracting every book from
the pictures.

The product brief is in [docs/BRIEF.md](docs/BRIEF.md) and the progress, decisions and open
questions in [docs/ROADMAP.md](docs/ROADMAP.md) (both in French).

## Repository

```
apps/mobile                  Expo app (React Native, expo-router)
packages/shared              Types and zod schemas shared by the app, scripts and Edge Functions
scripts/ingest-openlibrary   Builds the `exlibris_editions` catalogue index from the Open Library dumps
supabase                     Supabase project (config; migrations and Edge Functions from Phase 1)
docs                         Brief and roadmap
```

## Requirements

Node 22+, pnpm 12, Docker, the Supabase CLI and Xcode with an iOS simulator.

## Getting started

```bash
pnpm install
pnpm meili:up                                        # local Meilisearch on http://localhost:7711
cp .env.example .env                                 # Meilisearch URL and admin key for the scripts
cp apps/mobile/.env.example apps/mobile/.env.local   # then fill in the search key printed by `setup`
supabase start                                       # local Supabase (not used by the app before Phase 1)
```

Build the catalogue (see [scripts/ingest-openlibrary](scripts/ingest-openlibrary/README.md) for
durations and disk use; the dumps weigh about 18 GB):

```bash
pnpm ingest download
pnpm ingest build
pnpm ingest setup
pnpm ingest push --limit 500000    # the 500k most-edited works; drop --limit for everything
```

Run the app in Expo Go on the simulator:

```bash
pnpm --filter @exlibris/mobile ios
```

## Checks

```bash
pnpm typecheck
pnpm lint
pnpm test
pnpm format:check
```

## Conventions

- TypeScript strict everywhere; zod schemas live in `packages/shared`.
- Code, identifiers and commits in English; user-facing strings in French.
- No secret in the app: Meilisearch admin keys and LLM keys stay in scripts and Edge Functions.
- The catalogue lives in Meilisearch, not in Postgres. Keep the work / edition / copy distinction
  described in the brief.
