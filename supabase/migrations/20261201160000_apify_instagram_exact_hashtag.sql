begin;
set local lock_timeout = '5s';

-- The Apify Reels actor searches a hashtag as a word. Keep exact hashtag
-- searches exact when importing its results into the catalog.
do $$
declare
  old_source text;
  new_source text;
begin
  old_source := pg_get_functiondef('public.apify_import_dataset(jsonb)'::regprocedure);
  if strpos(old_source, $old$  if job.platform = 'instagram' then$old$) = 0
    or strpos(old_source, $old$    where code is not null and published_at between first_publication and job.created_at;$old$) = 0 then
    raise exception 'Apify Instagram import changed; review exact hashtag migration';
  end if;

  new_source := replace(old_source,
    $old$  if job.platform = 'instagram' then$old$,
    $new$  required_tag := lower(substring(normalize(job.keyword) from '^#([[:alnum:]_]{1,64})$'));
  if job.platform = 'instagram' then$new$);
  new_source := replace(new_source,
    $old$    where code is not null and published_at between first_publication and job.created_at;$old$,
    $new$    where code is not null and published_at between first_publication and job.created_at
      and (required_tag is null or exists (
        select 1 from regexp_matches(
          lower(normalize(coalesce(row->>'caption', ''))),
          '#([[:alnum:]_]{1,64})(?![[:alnum:]_])', 'g'
        ) as caption_tags(parts)
        where (caption_tags.parts)[1] = required_tag
      ));$new$);
  execute new_source;
end;
$$;

commit;
