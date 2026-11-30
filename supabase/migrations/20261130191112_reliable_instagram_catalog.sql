-- Additive repair for the existing hosted schema; preserves videos and creator records.
begin;
set local lock_timeout = '5s';
alter table public.videos add column if not exists catalog_removed boolean not null default false;

create table public.instagram_collection_jobs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id),
  request jsonb not null,
  run_id text,
  signature text,
  status text not null default 'starting' check (status in ('starting', 'running', 'complete', 'failed')),
  created_at timestamptz not null default now()
);
alter table public.instagram_collection_jobs enable row level security;
revoke all on public.instagram_collection_jobs from public, anon, authenticated;
grant select, insert, update on public.instagram_collection_jobs to authenticated;
create policy "Editors own Instagram jobs" on public.instagram_collection_jobs
for all to authenticated
using (user_id = (select auth.uid()) and (select private.current_team_role()) in ('admin','member'))
with check (user_id = (select auth.uid()) and (select private.current_team_role()) in ('admin','member'));
create index instagram_collection_jobs_owner_status on public.instagram_collection_jobs (user_id, status, created_at);

grant insert, update on public.instagram_creators to authenticated;
create policy "Editors insert Instagram creators" on public.instagram_creators
for insert to authenticated with check ((select private.current_team_role()) in ('admin','member'));
create policy "Editors update Instagram creators" on public.instagram_creators
for update to authenticated using ((select private.current_team_role()) in ('admin','member'))
with check ((select private.current_team_role()) in ('admin','member'));

create function public.register_instagram_creators(p_usernames text[], p_source_hashtag text)
returns void language plpgsql security invoker set search_path = '' as $$
begin
  if coalesce((select private.current_team_role()) not in ('admin','member'),true) then
    raise insufficient_privilege;
  end if;
  if p_source_hashtag is null or char_length(trim(p_source_hashtag)) not between 1 and 80
    or p_source_hashtag ~ '[[:space:]]' or cardinality(p_usernames) > 10000 then
    raise data_exception;
  end if;
  insert into public.instagram_creators(username,discovered_from,last_seen_at)
  select distinct lower(value),lower(p_source_hashtag),now()
  from unnest(p_usernames) as value where value ~ '^[A-Za-z0-9_.]{1,30}$'
  on conflict (username) do update set last_seen_at=now(), active=true;
end;
$$;
revoke all on function public.register_instagram_creators(text[],text) from public,anon;
grant execute on function public.register_instagram_creators(text[],text) to authenticated;

create or replace function public.search_saved_videos(
  p_platform public.video_platform, p_keywords text[], p_hashtags text[],
  p_from date, p_to date, p_min_views bigint, p_min_likes bigint, p_sort text, p_limit integer
)
returns setof public.videos
language sql stable security invoker
set search_path = ''
as $$
  select v.*
  from public.videos as v
  where not v.is_mock and not v.catalog_removed
    and (p_platform is null or v.platform = p_platform)
    and v.hashtags @> coalesce(p_hashtags, '{}'::text[])
    and not exists (
      select 1 from pg_catalog.unnest(p_keywords) as keyword(value)
      where pg_catalog.strpos(
        lower(normalize(concat_ws(' ', v.title, v.description, v.author, array_to_string(v.hashtags, ' ')))),
        keyword.value
      ) = 0
    )
    and (p_from is null or v.published_at >= (p_from::timestamp at time zone 'UTC'))
    and (p_to is null or v.published_at < ((p_to + 1)::timestamp at time zone 'UTC'))
    and (p_min_views is null or v.views >= p_min_views)
    and (p_min_likes is null or v.likes >= p_min_likes)
  order by
    case when p_sort = 'views' then v.views end desc nulls last,
    case when p_sort = 'likes' then v.likes end desc nulls last,
    v.published_at desc nulls last, v.id asc
  limit greatest(1, least(coalesce(p_limit, 24), 200));
$$;


create or replace function public.upsert_collected_instagram_video(
  p_external_id text, p_url text, p_author text, p_title text, p_description text,
  p_hashtags text[], p_published_at date, p_views bigint, p_likes bigint,
  p_source_hashtag text
)
returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  saved_id uuid;
begin
  if coalesce((select private.current_team_role()) not in ('admin', 'member'), true) then
    raise insufficient_privilege;
  end if;

  if p_author !~ '^[A-Za-z0-9_.]{1,30}$'
    or char_length(trim(p_source_hashtag)) not between 1 and 80
    or p_source_hashtag ~ '[[:space:]]'
  then
    raise data_exception;
  end if;

  insert into public.instagram_creators (username, discovered_from, last_seen_at)
  values (lower(p_author), lower(p_source_hashtag), now())
  on conflict (username) do update set
    last_seen_at = now(), active = true;

  insert into public.videos
    (platform, external_id, url, author, title, description, hashtags, published_at, views, likes, cover, is_mock)
  values (
    'instagram', p_external_id, p_url, lower(p_author), p_title, p_description,
    coalesce(p_hashtags, '{}'::text[]), p_published_at::timestamp at time zone 'UTC',
    p_views, p_likes, '', false
  )
  on conflict (platform, external_id) do update set
    url = excluded.url,
    author = excluded.author,
    published_at = coalesce(excluded.published_at, public.videos.published_at),
    views = case
      when excluded.views is null then public.videos.views
      when public.videos.views is null then excluded.views
      else greatest(public.videos.views, excluded.views)
    end,
    likes = case
      when excluded.likes is null then public.videos.likes
      when public.videos.likes is null then excluded.likes
      else greatest(public.videos.likes, excluded.likes)
    end,
    hashtags = coalesce((
      select array_agg(distinct tag order by tag)
      from unnest(public.videos.hashtags || excluded.hashtags) as tag
    ), '{}'::text[])
  returning id into saved_id;

  return saved_id;
end;
$$;


notify pgrst, 'reload schema';
commit;
