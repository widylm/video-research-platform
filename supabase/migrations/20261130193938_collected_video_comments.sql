-- Align new local workspaces with the comments-count column already present in production.
-- No additional write function or access privileges are introduced.
begin;
alter table public.videos add column if not exists comments bigint check(comments >= 0);
notify pgrst,'reload schema';
commit;
