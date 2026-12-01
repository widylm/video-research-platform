begin;
set local lock_timeout = '5s';

create table public.catalog_authors (
  platform public.video_platform not null,
  username text not null,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  primary key (platform, username)
);
create table public.hidden_catalog_hashtags (
  platform public.video_platform not null,
  hashtag text not null,
  hidden_at timestamptz not null default now(),
  primary key (platform, hashtag)
);
create table public.catalog_author_tags (
  platform public.video_platform not null,
  username text not null,
  hashtag text not null,
  primary key (platform, username, hashtag),
  foreign key (platform, username) references public.catalog_authors(platform, username) on delete cascade
);
create index catalog_author_tags_group on public.catalog_author_tags(platform, hashtag, username);

alter table public.catalog_authors enable row level security;
alter table public.catalog_author_tags enable row level security;
alter table public.hidden_catalog_hashtags enable row level security;
grant select on public.catalog_authors, public.catalog_author_tags to authenticated;
create policy "Team reads catalog authors" on public.catalog_authors
  for select to authenticated using ((select private.current_team_role()) in ('admin','member','viewer'));
create policy "Team reads catalog author tags" on public.catalog_author_tags
  for select to authenticated using ((select private.current_team_role()) in ('admin','member','viewer'));

create function private.catalog_tag(value text) returns text
language sql immutable set search_path = '' as $$
  select nullif(lower(trim(both '#' from trim(value))), '')
$$;

create function private.record_catalog_author(
  p_platform public.video_platform, p_username text, p_tags text[], p_seen_at timestamptz
) returns void language plpgsql security definer set search_path = '' as $$
declare
  normalized_username text := lower(trim(coalesce(p_username, '')));
begin
  if normalized_username = '' or char_length(normalized_username) > 100 then return; end if;
  insert into public.catalog_authors(platform, username, first_seen_at, last_seen_at)
  values(p_platform, normalized_username, coalesce(p_seen_at, now()), coalesce(p_seen_at, now()))
  on conflict (platform, username) do update set
    first_seen_at = least(public.catalog_authors.first_seen_at, excluded.first_seen_at),
    last_seen_at = greatest(public.catalog_authors.last_seen_at, excluded.last_seen_at);

  insert into public.catalog_author_tags(platform, username, hashtag)
  select distinct p_platform, normalized_username, private.catalog_tag(tag)
  from unnest(coalesce(p_tags, '{}'::text[])) tag
  where private.catalog_tag(tag) ~ '^[[:alnum:]_]{1,80}$'
    and not exists (
      select 1 from public.hidden_catalog_hashtags hidden
      where hidden.platform = p_platform and hidden.hashtag = private.catalog_tag(tag)
    )
  on conflict do nothing;
end;
$$;

create function private.catalog_video_author_trigger() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not new.is_mock then
    perform private.record_catalog_author(new.platform, new.author, '{}'::text[],
      coalesce(new.apify_measured_at, new.published_at, now()));
  end if;
  return new;
end;
$$;
create trigger catalog_video_author
after insert or update of author, hashtags on public.videos
for each row execute function private.catalog_video_author_trigger();

create function private.catalog_instagram_author_trigger() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.active then
    perform private.record_catalog_author('instagram', new.username, new.discovered_hashtags, new.last_seen_at);
  end if;
  return new;
end;
$$;
create trigger catalog_instagram_author
after insert or update of discovered_hashtags, last_seen_at on public.instagram_creators
for each row execute function private.catalog_instagram_author_trigger();

create function private.catalog_search_authors_trigger() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  item jsonb;
  tags text[];
begin
  if new.status <> 'succeeded' or jsonb_typeof(new.review_results) <> 'array' then return new; end if;
  if old.status = 'succeeded' and old.review_results = new.review_results then return new; end if;
  tags := case when new.keyword ~ '^#[[:alnum:]_]{1,80}$' then array[new.keyword] else '{}'::text[] end;
  for item in select value from jsonb_array_elements(new.review_results)
  loop
    perform private.record_catalog_author(new.platform, item->>'author', tags,
      coalesce(new.finished_at, now()));
  end loop;
  return new;
end;
$$;
create trigger catalog_search_authors
after update of status, review_results on private.apify_search_jobs
for each row execute function private.catalog_search_authors_trigger();

create function public.remove_catalog_hashtag(p_platform public.video_platform, p_hashtag text)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  normalized text := private.catalog_tag(p_hashtag);
  removed integer;
begin
  if (select private.current_team_role()) not in ('admin','member') then raise insufficient_privilege; end if;
  if normalized is null or normalized !~ '^[[:alnum:]_]{1,80}$' then raise invalid_parameter_value; end if;
  insert into public.hidden_catalog_hashtags(platform, hashtag) values(p_platform, normalized)
  on conflict do nothing;
  delete from public.catalog_author_tags where platform = p_platform and hashtag = normalized;
  get diagnostics removed = row_count;
  return removed;
end;
$$;
revoke all on function public.remove_catalog_hashtag(public.video_platform,text) from public, anon;
grant execute on function public.remove_catalog_hashtag(public.video_platform,text) to authenticated;

do $$
declare row record;
  item jsonb;
begin
  for row in select platform, author, coalesce(apify_measured_at, published_at) seen_at
    from public.videos where not is_mock
  loop
    perform private.record_catalog_author(row.platform, row.author, '{}'::text[], row.seen_at);
  end loop;
  for row in select username, discovered_hashtags, last_seen_at
    from public.instagram_creators where active
  loop
    perform private.record_catalog_author('instagram', row.username, row.discovered_hashtags, row.last_seen_at);
  end loop;
  for row in select platform, keyword, review_results, coalesce(finished_at, created_at) seen_at
    from private.apify_search_jobs where status = 'succeeded' and jsonb_typeof(review_results) = 'array'
  loop
    for item in select value from jsonb_array_elements(row.review_results)
    loop
      perform private.record_catalog_author(row.platform, item->>'author',
        case when row.keyword ~ '^#[[:alnum:]_]{1,80}$' then array[row.keyword] else '{}'::text[] end,
        row.seen_at);
    end loop;
  end loop;
end;
$$;

notify pgrst, 'reload schema';
commit;
