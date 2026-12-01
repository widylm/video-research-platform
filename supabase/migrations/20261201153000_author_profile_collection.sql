begin;
set local lock_timeout = '5s';

alter table public.catalog_authors
  add column if not exists last_profile_collected_at timestamptz,
  add column if not exists last_profile_period_days integer;

create function public.save_author_profile_video(
  p_platform public.video_platform, p_external_id text, p_url text, p_author text,
  p_title text, p_description text, p_hashtags text[], p_published_at timestamptz,
  p_views bigint, p_plays bigint, p_likes bigint, p_comments bigint
)
returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare saved_id uuid;
begin
  if coalesce((select private.current_team_role()) not in ('admin','member'), true) then
    raise insufficient_privilege;
  end if;
  if p_platform not in ('instagram','tiktok')
    or p_external_id is null or char_length(p_external_id) not between 1 and 64
    or p_author !~ '^[A-Za-z0-9_.]{1,30}$'
    or p_url is null or char_length(p_url) > 500
    or p_views < 0 or p_plays < 0 or p_likes < 0 or p_comments < 0
  then
    raise data_exception;
  end if;

  insert into public.videos
    (platform, external_id, url, author, title, description, hashtags,
     published_at, views, plays, likes, comments, cover, is_mock)
  values
    (p_platform, p_external_id, p_url, lower(p_author), left(coalesce(p_title,''),120),
     left(coalesce(p_description,''),2200), coalesce(p_hashtags,'{}'::text[]),
     p_published_at, p_views, p_plays, p_likes, p_comments, '', false)
  on conflict (platform,external_id) do update set
    url = excluded.url,
    author = excluded.author,
    published_at = coalesce(excluded.published_at,public.videos.published_at),
    views = case when excluded.views is null then public.videos.views
      else greatest(coalesce(public.videos.views,0),excluded.views) end,
    plays = case when excluded.plays is null then public.videos.plays
      else greatest(coalesce(public.videos.plays,0),excluded.plays) end,
    likes = case when excluded.likes is null then public.videos.likes
      else greatest(coalesce(public.videos.likes,0),excluded.likes) end,
    comments = case when excluded.comments is null then public.videos.comments
      else greatest(coalesce(public.videos.comments,0),excluded.comments) end,
    description = case when excluded.description = '' then public.videos.description else excluded.description end,
    title = case when excluded.title = '' then public.videos.title else excluded.title end,
    hashtags = coalesce((select array_agg(distinct tag order by tag)
      from unnest(public.videos.hashtags || excluded.hashtags) tag),'{}'::text[])
  returning id into saved_id;
  return saved_id;
end;
$$;
revoke all on function public.save_author_profile_video(
  public.video_platform,text,text,text,text,text,text[],timestamptz,bigint,bigint,bigint,bigint
) from public,anon;
grant execute on function public.save_author_profile_video(
  public.video_platform,text,text,text,text,text,text[],timestamptz,bigint,bigint,bigint,bigint
) to authenticated;

create function public.mark_author_profile_collected(
  p_platform public.video_platform, p_username text, p_days integer
)
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  if coalesce((select private.current_team_role()) not in ('admin','member'), true) then
    raise insufficient_privilege;
  end if;
  if p_days not between 1 and 365 or p_username !~ '^[A-Za-z0-9_.]{1,30}$' then
    raise data_exception;
  end if;
  update public.catalog_authors set last_profile_collected_at = now(), last_profile_period_days = p_days
  where platform = p_platform and username = lower(p_username);
  if not found then raise data_exception; end if;
end;
$$;
revoke all on function public.mark_author_profile_collected(public.video_platform,text,integer) from public,anon;
grant execute on function public.mark_author_profile_collected(public.video_platform,text,integer) to authenticated;

notify pgrst,'reload schema';
commit;
