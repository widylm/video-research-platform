begin;

set local lock_timeout = '5s';

create table public.instagram_creators (
  username text primary key check (username ~ '^[A-Za-z0-9_.]{1,30}$'),
  discovered_from text not null check (char_length(discovered_from) between 1 and 80),
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  last_collected_at timestamptz,
  active boolean not null default true
);

alter table public.instagram_creators enable row level security;
revoke all on public.instagram_creators from anon, authenticated;
grant select on public.instagram_creators to authenticated;

create policy "Team reads discovered Instagram creators" on public.instagram_creators
for select to authenticated using ((select private.current_team_role()) is not null);

alter table public.search_jobs drop constraint if exists search_jobs_provider_check;
alter table public.search_jobs
  add constraint search_jobs_provider_check check (provider in ('mock', 'catalog', 'apify'));

create function public.upsert_collected_instagram_video(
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
    or p_source_hashtag ~ '\\s'
  then
    raise data_exception;
  end if;

  insert into public.instagram_creators (username, discovered_from, last_seen_at, last_collected_at)
  values (lower(p_author), lower(p_source_hashtag), now(), now())
  on conflict (username) do update set
    last_seen_at = now(), last_collected_at = now(), active = true;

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

revoke all on function public.upsert_collected_instagram_video(
  text, text, text, text, text, text[], date, bigint, bigint, text
) from public, anon;
grant execute on function public.upsert_collected_instagram_video(
  text, text, text, text, text, text[], date, bigint, bigint, text
) to authenticated;

notify pgrst, 'reload schema';

commit;
