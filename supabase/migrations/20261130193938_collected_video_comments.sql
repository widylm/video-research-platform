begin;
set local lock_timeout='5s';
alter table public.videos add column if not exists comments bigint check(comments >= 0);
create function public.upsert_collected_instagram_video_with_metrics(
  p_external_id text,p_url text,p_author text,p_title text,p_description text,p_hashtags text[],
  p_published_at date,p_views bigint,p_likes bigint,p_source_hashtag text,p_comments bigint
) returns uuid language plpgsql volatile security definer set search_path='' as $$
declare saved_id uuid;
begin
  if coalesce((select private.current_team_role()) not in ('admin','member'),true) then raise insufficient_privilege; end if;
  if p_comments < 0 then raise data_exception; end if;
  saved_id := public.upsert_collected_instagram_video(p_external_id,p_url,p_author,p_title,p_description,p_hashtags,
    p_published_at,p_views,p_likes,p_source_hashtag);
  update public.videos set comments=coalesce(p_comments,comments) where id=saved_id;
  return saved_id;
end;
$$;
revoke all on function public.upsert_collected_instagram_video_with_metrics(text,text,text,text,text,text[],date,bigint,bigint,text,bigint) from public,anon;
grant execute on function public.upsert_collected_instagram_video_with_metrics(text,text,text,text,text,text[],date,bigint,bigint,text,bigint) to authenticated;
notify pgrst,'reload schema';
commit;
