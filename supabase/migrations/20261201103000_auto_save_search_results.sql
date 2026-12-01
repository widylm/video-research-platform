begin;
set local lock_timeout = '5s';

create function private.auto_save_apify_review()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  inserted_count integer;
  result_count integer;
begin
  if new.status <> 'succeeded' or jsonb_typeof(new.review_results) <> 'array' then
    return new;
  end if;
  result_count := jsonb_array_length(new.review_results);
  if result_count = 0 or (old.status = 'succeeded' and old.review_results = new.review_results) then
    return new;
  end if;
  inserted_count := private.apify_store_catalog(new, new.review_results, coalesce(new.finished_at, now()));
  update private.apify_search_jobs
  set saved_count = greatest(coalesce(saved_count, 0), result_count),
      new_count = coalesce(new_count, 0) + inserted_count
  where id = new.id;
  return new;
end;
$$;

create trigger auto_save_apify_review
after update of status, review_results on private.apify_search_jobs
for each row execute function private.auto_save_apify_review();

do $$
declare
  job private.apify_search_jobs;
  inserted_count integer;
begin
  for job in
    select * from private.apify_search_jobs
    where status = 'succeeded' and jsonb_typeof(review_results) = 'array'
      and jsonb_array_length(review_results) > 0
    order by created_at
  loop
    inserted_count := private.apify_store_catalog(job, job.review_results,
      coalesce(job.finished_at, job.created_at));
    update private.apify_search_jobs
    set saved_count = greatest(coalesce(saved_count, 0), jsonb_array_length(job.review_results)),
        new_count = coalesce(new_count, 0) + inserted_count
    where id = job.id;
  end loop;
end;
$$;

commit;
