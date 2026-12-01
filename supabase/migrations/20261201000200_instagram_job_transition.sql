begin;
set local lock_timeout = '5s';
alter table public.instagram_collection_jobs add column if not exists transition_started_at timestamptz;
commit;
