begin;
set local lock_timeout = '5s';

update public.instagram_creators c
set discovered_from = case when c.discovered_from = 'profile' then 'profile'
    else private.catalog_tag(c.discovered_from) end,
  discovered_hashtags = coalesce((
    select array_agg(distinct private.catalog_tag(tag) order by private.catalog_tag(tag))
    from unnest(c.discovered_hashtags) tag
    where private.catalog_tag(tag) is not null
  ), '{}'::text[])
where c.discovered_from like '#%'
  or exists(select 1 from unnest(c.discovered_hashtags) tag where tag like '#%');

create or replace function public.register_instagram_creators(p_usernames text[], p_source_hashtag text)
returns void language plpgsql security invoker set search_path = '' as $$
declare
  source_tag text := private.catalog_tag(p_source_hashtag);
begin
  if coalesce((select private.current_team_role()) not in ('admin','member'),true) then raise insufficient_privilege; end if;
  if source_tag is null or source_tag !~ '^[[:alnum:]_]{1,80}$'
    or cardinality(p_usernames) > 10000 then raise data_exception; end if;
  insert into public.instagram_creators(username,discovered_from,last_seen_at,discovered_hashtags)
  select distinct lower(value), source_tag, now(),
    case when source_tag = 'profile' then '{}'::text[] else array[source_tag] end
  from unnest(p_usernames) as value where value ~ '^[A-Za-z0-9_.]{1,30}$'
  on conflict (username) do update set last_seen_at=now(), active=true,
    discovered_hashtags = array(select distinct tag from unnest(
      public.instagram_creators.discovered_hashtags || excluded.discovered_hashtags) tag order by tag);
end;
$$;

notify pgrst, 'reload schema';
commit;
