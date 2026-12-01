begin;
set local lock_timeout = '5s';

alter table private.apify_search_jobs drop constraint apify_search_jobs_period_check;
alter table private.apify_search_jobs add constraint apify_search_jobs_period_check
  check (period = any(array['24h','7d','10d','30d']));

do $$
declare
  old_source text;
  new_source text;
begin
  old_source := pg_get_functiondef('private.scrapecreators_accept_page(text)'::regprocedure);
  if strpos(old_source, $old$case job.period when '24h' then 24 when '7d' then 168 else 720 end$old$) = 0 then
    raise exception 'ScrapeCreators period expression changed; review migration';
  end if;
  new_source := replace(old_source,
    $old$case job.period when '24h' then 24 when '7d' then 168 else 720 end$old$,
    $new$case job.period when '24h' then 24 when '7d' then 168 when '10d' then 240 else 720 end$new$);
  execute new_source;

  old_source := pg_get_functiondef('public.apify_import_dataset(jsonb)'::regprocedure);
  if strpos(old_source, $old$when '7d' then interval '168 hours'$old$) = 0 then
    raise exception 'Apify period expression changed; review migration';
  end if;
  new_source := replace(old_source,
    $old$when '7d' then interval '168 hours'$old$,
    $new$when '7d' then interval '168 hours' when '10d' then interval '240 hours'$new$);
  execute new_source;

  old_source := pg_get_functiondef('public.instagram_coregent_import(text)'::regprocedure);
  if strpos(old_source, $old$when '7d' then interval '168 hours'$old$) = 0 then
    raise exception 'Coregent period expression changed; review migration';
  end if;
  new_source := replace(old_source,
    $old$when '7d' then interval '168 hours'$old$,
    $new$when '7d' then interval '168 hours' when '10d' then interval '240 hours'$new$);
  execute new_source;
end;
$$;

notify pgrst, 'reload schema';
commit;
