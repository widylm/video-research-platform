begin;
set local lock_timeout = '5s';
alter table public.instagram_creators add column discovered_hashtags text[] not null default '{}';
update public.instagram_creators set discovered_hashtags = array[discovered_from] where discovered_from <> 'profile';
create or replace function public.register_instagram_creators(p_usernames text[], p_source_hashtag text)
returns void language plpgsql security invoker set search_path = '' as $$
begin
  if coalesce((select private.current_team_role()) not in ('admin','member'),true) then raise insufficient_privilege; end if;
  if p_source_hashtag is null or char_length(trim(p_source_hashtag)) not between 1 and 80
    or p_source_hashtag ~ '[[:space:]]' or cardinality(p_usernames) > 10000 then raise data_exception; end if;
  insert into public.instagram_creators(username,discovered_from,last_seen_at,discovered_hashtags)
  select distinct lower(value),lower(p_source_hashtag),now(),
    case when p_source_hashtag = 'profile' then '{}'::text[] else array[lower(p_source_hashtag)] end
  from unnest(p_usernames) as value where value ~ '^[A-Za-z0-9_.]{1,30}$'
  on conflict (username) do update set last_seen_at=now(), active=true,
    discovered_hashtags = array(select distinct tag from unnest(
      public.instagram_creators.discovered_hashtags || excluded.discovered_hashtags) tag order by tag);
end;
$$;
notify pgrst, 'reload schema';
commit;
