-- Cover cache: a public bucket for catalogue covers, misses only the service role sees.
begin;
create extension if not exists pgtap with schema extensions;
select plan(7);

select is(
  (select public from storage.buckets where id = 'catalogue-covers'), true,
  'catalogue-covers is a public bucket');
select is(
  (select public from storage.buckets where id = 'covers'), false,
  'household covers stay private');

-- Service role: records and reads a miss.
set local role service_role;
select lives_ok(
  $$insert into public.cover_misses (path) values ('isbn/9782070612758-M.jpg')$$,
  'the service role records a miss');
select throws_ok(
  $$insert into public.cover_misses (path) values ('../secret.jpg')$$,
  '23514', null, 'a path outside the cache layout is refused');
select is((select count(*) from public.cover_misses)::int, 1, 'the service role reads misses');
reset role;

-- App users and anonymous callers do not see the table.
set local role authenticated;
select throws_ok($$select * from public.cover_misses$$, '42501', null,
  'a signed-in user cannot read misses');
reset role;
set local role anon;
select throws_ok($$insert into public.cover_misses (path) values ('id/1-M.jpg')$$, '42501', null,
  'an anonymous caller cannot write misses');
reset role;

select * from finish();
rollback;
