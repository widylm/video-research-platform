begin;
set local lock_timeout = '5s';

create function public.search_research_videos(
  p_hashtags text[], p_phrases text[], p_from date, p_limit integer
)
returns setof public.videos
language sql stable security invoker
set search_path = ''
as $$
  select v.*
  from public.videos v
  where v.platform = 'instagram' and not v.is_mock and not v.catalog_removed
    and (p_from is null or v.published_at >= (p_from::timestamp at time zone 'UTC'))
    and (
      v.hashtags && coalesce(p_hashtags, '{}'::text[])
      or exists (
        select 1 from unnest(coalesce(p_phrases, '{}'::text[])) phrase
        where char_length(trim(phrase)) >= 2
          and pg_catalog.strpos(lower(coalesce(v.description, '')), lower(phrase)) > 0
      )
    )
  order by v.views desc nulls last, v.published_at desc nulls last, v.id
  limit greatest(1, least(coalesce(p_limit, 200), 200));
$$;

revoke all on function public.search_research_videos(text[], text[], date, integer) from public, anon;
grant execute on function public.search_research_videos(text[], text[], date, integer) to authenticated;
notify pgrst, 'reload schema';
commit;
