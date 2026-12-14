-- Profile photos (requested 2026-12-14): the app uploads a square JPEG to the public bucket
-- `avatars` (`{user_id}/{uuid}.jpg`) and stores its public URL in `profiles.avatar_url` with
-- `update_my_profile(p_avatar_url)`. An empty string means "no photo": the RPC keeps the current
-- value on null, so the app sends '' to go back to the initial.
--
-- The bucket is public on purpose: friends, library members and people who receive an invitation
-- all see the photo, and their clients read it without a signed URL. The file name is a random
-- UUID, so a photo is only reachable by someone who was given its URL. Writes are limited to the
-- caller's own folder.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('avatars', 'avatars', true, 1048576, array['image/jpeg'])
on conflict (id) do nothing;

create policy avatars_select_own on storage.objects
  for select to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = (select auth.uid())::text);

create policy avatars_insert_own on storage.objects
  for insert to authenticated
  with check (bucket_id = 'avatars' and (storage.foldername(name))[1] = (select auth.uid())::text);

create policy avatars_delete_own on storage.objects
  for delete to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = (select auth.uid())::text);
