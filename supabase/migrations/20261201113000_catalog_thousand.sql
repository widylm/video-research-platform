begin;
set local lock_timeout = '5s';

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
  limit greatest(1, least(coalesce(p_limit, 24), 1000));
$$;

notify pgrst, 'reload schema';
commit;
