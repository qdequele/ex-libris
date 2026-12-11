-- Local development settings only (run by `supabase db reset`). No users: tests create their own.
--
-- The outbox trigger wakes the `sync-library` Edge Function with these Vault secrets. From inside
-- the database container the API gateway is reachable as `kong:8000`. The secret must equal
-- SYNC_LIBRARY_SECRET in supabase/functions/.env. On a hosted project, set both with
-- `vault.create_secret` (see supabase/README.md), never from this file.
select vault.create_secret(
  'http://kong:8000/functions/v1/sync-library',
  'library_sync_url',
  'URL of the sync-library Edge Function, called by private.wake_library_sync()'
);

select vault.create_secret(
  'exlibris-local-dev-sync-secret',
  'library_sync_secret',
  'Shared secret sent as x-sync-secret to sync-library (SYNC_LIBRARY_SECRET)'
);
