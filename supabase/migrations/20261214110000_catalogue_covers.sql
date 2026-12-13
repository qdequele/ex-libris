-- Cover cache (requested 2026-12-14): catalogue covers are copied, the first time someone needs
-- them, into the public bucket `catalogue-covers` (`id/{cover_id}-{M|L}.jpg`,
-- `isbn/{isbn13}-{M|L}.jpg`). The app reads the bucket directly; the `cover` Edge Function fills
-- it on a miss, with the service role.
--
-- The bucket is public on purpose: it only holds catalogue images that anyone can already fetch
-- from their source, never a household's files (those stay in the private `covers` bucket). No
-- storage policy is needed: public objects are read through `/storage/v1/object/public/`, and
-- only the service role writes.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'catalogue-covers',
  'catalogue-covers',
  true,
  2097152,
  array['image/jpeg', 'image/png', 'image/webp', 'image/gif']
)
on conflict (id) do nothing;

-- A cover no source has: asked again after `private.cover_miss_ttl()` rather than on every
-- display. Written and read by the `cover` function only (service role, RLS without policy).
create table public.cover_misses (
  path text primary key check (path ~ '^(id/[0-9]{1,10}|isbn/97[89][0-9]{10})-(M|L)\.jpg$'),
  checked_at timestamptz not null default now()
);

alter table public.cover_misses enable row level security;
revoke all on public.cover_misses from anon, authenticated;
grant select, insert, update, delete on public.cover_misses to service_role;

comment on table public.cover_misses is
  'Covers the cover function found nowhere, with when it last looked (asked again after 30 days).';
