"use server";

import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import {
  ApifyInstagramError, apifyInstagramConfig, authorsFromInstagramRows, coauthorsFromMatchingInstagramRows, buildHashtagDiscoveryInput,
  buildProfileReelsInput, normalizeApifyInstagramRows, normalizeInstagramHashtag,
  readApifyDataset, readApifyRun, startApifyRun,
} from "@/lib/providers/apify-instagram";
import type { BulkVideo } from "@/lib/bulk-search";
import { platformVideoTitle, type Video } from "@/lib/videos";
import { toVideo, videoColumns, workspace, type VideoRow } from "@/lib/workspace";

const username = z.string().trim().toLowerCase().regex(/^[a-z0-9_.]{1,30}$/);
const hashtag = z.string().trim().min(1).max(81).refine((value) => normalizeInstagramHashtag(value) !== null);
const optionalHashtag = z.string().trim().max(81).default("").refine((value) => !value || normalizeInstagramHashtag(value) !== null);
const discoveryRequest = z.object({ hashtag, seedLimit: z.number().int().min(10).max(200).default(100) });
const researchRequest = discoveryRequest.extend({
  days: z.number().int().min(1).max(365).default(90),
  maxAuthors: z.number().int().min(1).max(200).default(10),
  perAuthorLimit: z.number().int().min(1).max(200).default(100),
  matchHashtags: z.array(hashtag).max(20).default([]),
  matchPhrases: z.array(z.string().trim().min(2).max(80)).max(20).default([]),
});
const authorRequest = z.object({
  author: username, days: z.number().int().min(1).max(365),
  perAuthorLimit: z.number().int().min(1).max(200).default(100), hashtag: optionalHashtag,
});
const jobSchema = z.discriminatedUnion("stage", [
  z.object({ stage: z.literal("discovering"), runId: z.string().regex(/^[A-Za-z0-9]{8,32}$/),
    hashtag, seedLimit: z.number().int().min(10).max(200),
    days: z.number().int().min(1).max(365).optional(),
    maxAuthors: z.number().int().min(1).max(200).optional(),
    perAuthorLimit: z.number().int().min(1).max(200).optional(),
    matchHashtags: z.array(hashtag).max(20).optional(),
    matchPhrases: z.array(z.string().trim().min(2).max(80)).max(20).optional() }),
  z.object({ stage: z.literal("profiles"), runId: z.string().regex(/^[A-Za-z0-9]{8,32}$/),
    author: username, days: z.number().int().min(1).max(365),
    perAuthorLimit: z.number().int().min(1).max(200), hashtag: optionalHashtag }),
  z.object({ stage: z.literal("research_profiles"), runId: z.string().regex(/^[A-Za-z0-9]{8,32}$/),
    hashtag, days: z.number().int().min(1).max(365), perAuthorLimit: z.number().int().min(1).max(200),
    maxAuthors: z.number().int().min(1).max(200),
    authors: z.array(username).min(1).max(200), authorIndex: z.number().int().min(0),
    collected: z.number().int().min(0), saved: z.number().int().min(0),
    matchHashtags: z.array(hashtag).max(20), matchPhrases: z.array(z.string().trim().min(2).max(80)).max(20) }),
]);

export type InstagramCreator = Readonly<{
  username: string; discoveredFrom: string; hashtags: string[]; firstSeenAt: string;
  lastSeenAt: string; lastCollectedAt: string | null;
}>;
type CollectionRequest = z.infer<typeof jobSchema>;
export type InstagramCollectionJob = { id: string };
export type InstagramCollectionProgress = Readonly<{
  state: "running"; job: InstagramCollectionJob; message: string;
}> | Readonly<{
  state: "complete"; kind: "creators"; creators: InstagramCreator[]; found: number; saved: number;
}> | Readonly<{
  state: "complete"; kind: "videos"; author: string; videos: Video[]; collected: number; saved: number;
}> | Readonly<{
  state: "complete"; kind: "research"; videos: Video[]; authors: number; collected: number; saved: number;
}>;

type ActionResult<T> = { data: T } | { error: string };
const terminalFailures = new Set(["FAILED", "TIMED-OUT", "ABORTED"]);

async function teamWorkspace() {
  const session = await workspace();
  if (session.mode !== "team") throw new ApifyInstagramError("Войдите в рабочее пространство.");
  return session;
}

async function editorWorkspace() {
  const session = await teamWorkspace();
  if (session.profile.role === "viewer") throw new ApifyInstagramError("Сбор доступен администраторам и участникам.");
  return session;
}

async function readCreators(session: Awaited<ReturnType<typeof editorWorkspace>>): Promise<InstagramCreator[]> {
  type CreatorRow = { username: string; discovered_from: string; discovered_hashtags: string[] | null;
    first_seen_at: string; last_seen_at: string; last_collected_at: string | null };
  const rows: CreatorRow[] = [];
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await session.supabase.from("instagram_creators")
      .select("username, discovered_from, discovered_hashtags, first_seen_at, last_seen_at, last_collected_at")
      .eq("active", true).order("last_seen_at", { ascending: false }).order("username")
      .range(offset, offset + 499).returns<CreatorRow[]>();
    if (error) throw error;
    rows.push(...(data ?? []));
    if (!data || data.length < 500) break;
  }
  return rows.map((row) => ({ username: row.username, discoveredFrom: row.discovered_from, hashtags: row.discovered_hashtags ?? [],
    firstSeenAt: row.first_seen_at, lastSeenAt: row.last_seen_at, lastCollectedAt: row.last_collected_at }));
}

async function saveVideos(session: Awaited<ReturnType<typeof editorWorkspace>>, videos: readonly BulkVideo[], source: string) {
  let saved = 0;
  const sourceHashtag = normalizeInstagramHashtag(source) ?? "profile";
  for (let offset = 0; offset < videos.length; offset += 10) {
    const results = await Promise.all(videos.slice(offset, offset + 10).map(async (video) => {
      if (!video.url || !video.author) return false;
      const description = (video.originalDescription ?? "").slice(0, 2_200);
      const firstLine = description.split(/\r?\n/, 1)[0]?.trim();
      const title = (video.originalTitle ?? firstLine ?? platformVideoTitle(video.platform)).slice(0, 120)
        || platformVideoTitle(video.platform);
      const collected = await session.supabase.rpc("upsert_collected_instagram_video", {
        p_external_id: video.externalId, p_url: video.url, p_author: video.author, p_title: title,
        p_description: description, p_hashtags: (video.hashtags ?? []).slice(0, 30),
        p_published_at: video.publishedAt?.slice(0, 10) ?? null, p_views: video.views,
        p_likes: video.likes, p_source_hashtag: sourceHashtag,
      });
      if (collected.error) throw new ApifyInstagramError("Не все ролики сохранены. Повторите проверку задания: уже записанные ролики не создадут дубли.");
      return true;
    }));
    saved += results.filter(Boolean).length;
  }
  return saved;
}

async function claimAdvance(session: Awaited<ReturnType<typeof editorWorkspace>>, id: string, runId: string) {
  const { data, error } = await session.supabase.from("instagram_collection_jobs")
    .update({ status: "starting", transition_started_at: new Date().toISOString() })
    .eq("id", id).eq("status", "running").eq("run_id", runId)
    .select("id").maybeSingle();
  if (error) throw error;
  return !!data;
}

function message(error: unknown) {
  return error instanceof ApifyInstagramError ? error.message : "Не удалось выполнить сбор Instagram.";
}

export async function listInstagramCreators(): Promise<ActionResult<InstagramCreator[]>> {
  try { return { data: await readCreators(await teamWorkspace()) }; }
  catch (error) { return { error: message(error) }; }
}

function signJob(id: string, runId: string, request: unknown, token: string) {
  return createHmac("sha256", token).update(JSON.stringify([id, runId, Object.fromEntries(Object.entries(request as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)))])).digest("hex");
}

async function startCollection(request: Omit<Extract<CollectionRequest, {stage: "discovering"}>, "runId"> | Omit<Extract<CollectionRequest, {stage: "profiles"}>, "runId">) {
  const session = await editorWorkspace();
  const config = apifyInstagramConfig(process.env);
  if (!config) throw new ApifyInstagramError("Сбор Instagram не настроен: добавьте APIFY_TOKEN в Cloudflare.");
  const { data: job, error } = await session.supabase.from("instagram_collection_jobs")
    .insert({ request }).select("id").single();
  if (error || !job) throw new ApifyInstagramError("Не удалось записать задание. Проверьте миграции базы.");
  try {
    const run = await startApifyRun(config,
      request.stage === "discovering" ? config.discoveryActorId : config.profileActorId,
      request.stage === "discovering" ? buildHashtagDiscoveryInput(request.hashtag, request.seedLimit)
        : buildProfileReelsInput([request.author], request.days, request.perAuthorLimit));
    const { error: saveError } = await session.supabase.from("instagram_collection_jobs")
      .update({ run_id: run.id, signature: signJob(job.id, run.id, request, config.token), status: "running" }).eq("id", job.id);
    if (saveError) throw new ApifyInstagramError(`Apify запущен (${run.id}), но запись задания не обновлена. Не запускайте повторно; обратитесь к администратору.`);
    return { state: "running" as const, job: { id: job.id }, message: "Задание запущено. Результат сохранится в каталог после завершения." };
  } catch (error) {
    await session.supabase.from("instagram_collection_jobs").update({ status: "failed" }).eq("id", job.id);
    throw error;
  }
}

export async function discoverInstagramCreators(input: unknown): Promise<ActionResult<InstagramCollectionProgress>> {
  const parsed = discoveryRequest.safeParse(input);
  if (!parsed.success) return { error: "Укажите один корректный хэштег и лимит от 10 до 200." };
  try { return { data: await startCollection({ stage: "discovering", ...parsed.data }) }; }
  catch (error) { return { error: message(error) }; }
}

export async function startInstagramResearch(input: unknown): Promise<ActionResult<InstagramCollectionProgress>> {
  const parsed = researchRequest.safeParse(input);
  if (!parsed.success) return { error: "Проверьте хэштег и ограничения сбора." };
  try { return { data: await startCollection({ stage: "discovering", ...parsed.data }) }; }
  catch (error) { return { error: message(error) }; }
}

export async function collectInstagramAuthorVideos(input: unknown): Promise<ActionResult<InstagramCollectionProgress>> {
  const parsed = authorRequest.safeParse(input);
  if (!parsed.success) return { error: "Выберите автора, период и корректный хэштег." };
  try { return { data: await startCollection({ stage: "profiles", ...parsed.data }) }; }
  catch (error) { return { error: message(error) }; }
}

export async function pendingInstagramCollections(): Promise<ActionResult<InstagramCollectionJob[]>> {
  try {
    const session = await editorWorkspace();
    const { data, error } = await session.supabase.from("instagram_collection_jobs").select("id")
      .in("status", ["running", "starting"]).not("run_id", "is", null).order("created_at").limit(20);
    if (error) throw error;
    return { data: data ?? [] };
  } catch (error) { return { error: message(error) }; }
}

export async function pollInstagramCollection(input: unknown): Promise<ActionResult<InstagramCollectionProgress>> {
  const parsed = z.object({ id: z.uuid() }).safeParse(input);
  if (!parsed.success) return { error: "Состояние задания повреждено." };
  try {
    const session = await editorWorkspace();
    const { data: stored, error } = await session.supabase.from("instagram_collection_jobs")
      .select("request, run_id, signature, status, transition_started_at").eq("id", parsed.data.id).single();
    if (error || !stored) throw new ApifyInstagramError("Задание недоступно.");
    if (stored.status === "starting") {
      if (stored.transition_started_at && Date.now() - Date.parse(stored.transition_started_at) > 180_000)
        throw new ApifyInstagramError("Переход между авторами прервался. Не запускайте сбор повторно: проверьте задание Apify с администратором.");
      return { data: { state: "running", job: parsed.data,
        message: "Сохраняем результат и запускаем следующего автора…" } };
    }
    const request = jobSchema.parse({ ...stored.request, runId: stored.run_id });
    const config = apifyInstagramConfig(process.env);
    if (!config) throw new ApifyInstagramError("В Cloudflare не найден APIFY_TOKEN.");
    // JSONB reorders object keys, so sign the validated canonical request rather than raw stored JSON.
    const { runId: signedRun, ...signedRequest } = request;
    if (!/^[a-f0-9]{64}$/.test(stored.signature ?? "") || !timingSafeEqual(
      Buffer.from(stored.signature, "hex"), Buffer.from(signJob(parsed.data.id, signedRun, signedRequest, config.token), "hex"))) {
      throw new ApifyInstagramError("Подпись задания недействительна. Обратитесь к администратору.");
    }
    const current = await readApifyRun(config, request.runId);
    if (terminalFailures.has(current.status)) {
      await session.supabase.from("instagram_collection_jobs").update({ status: "failed" }).eq("id", parsed.data.id);
      throw new ApifyInstagramError(`Apify остановил задание: ${current.status}.`);
    }
    if (current.status !== "SUCCEEDED" || !current.datasetId) return { data: { state: "running", job: parsed.data,
      message: request.stage === "discovering" ? "Ищем авторов…" : request.stage === "profiles"
        ? `Собираем Reels @${request.author}…`
        : `Собираем Reels автора ${request.authorIndex + 1} из ${request.authors.length}…` } };
    const rows = await readApifyDataset(config, current.datasetId);
    const videos = normalizeApifyInstagramRows(rows,
      request.stage === "discovering" ? "apify:hashtag" : "apify:profile-reels");
    const authors = authorsFromInstagramRows(rows);
    const { error: creatorsError } = await session.supabase.rpc("register_instagram_creators", {
      p_usernames: authors, p_source_hashtag: request.hashtag || "profile",
    });
    if (creatorsError) throw new ApifyInstagramError("Не удалось сохранить библиотеку авторов. Повторите проверку задания.");
    const saved = await saveVideos(session, videos, request.hashtag || "profile");
    if (request.stage === "discovering" && request.days && request.maxAuthors && request.perAuthorLimit) {
      const targetTag = normalizeInstagramHashtag(request.hashtag);
      const known = (await readCreators(session)).filter((creator) => targetTag && creator.hashtags.includes(targetTag));
      const collectionTime = new Map(known.map((creator) => [creator.username, creator.lastCollectedAt]));
      const selectedAuthors = Array.from(new Set([...authors, ...known.map((creator) => creator.username)]))
        .sort((a, b) => (collectionTime.get(a) ?? "").localeCompare(collectionTime.get(b) ?? ""))
        .slice(0, request.maxAuthors);
      if (!selectedAuthors.length) throw new ApifyInstagramError("По хэштегу пока не найдено авторов. Попробуйте соседний хэштег.");
      const next = { stage: "research_profiles" as const, hashtag: request.hashtag,
        days: request.days, perAuthorLimit: request.perAuthorLimit, maxAuthors: request.maxAuthors, authors: selectedAuthors,
        authorIndex: 0, collected: videos.length, saved,
        matchHashtags: request.matchHashtags ?? [], matchPhrases: request.matchPhrases ?? [] };
      if (!await claimAdvance(session, parsed.data.id, request.runId)) return { data: { state: "running", job: parsed.data,
        message: "Другой запрос уже продолжает сбор…" } };
      const run = await startApifyRun(config, config.profileActorId,
        buildProfileReelsInput([selectedAuthors[0]], next.days, next.perAuthorLimit));
      const { error: updateError } = await session.supabase.from("instagram_collection_jobs")
        .update({ request: next, run_id: run.id, status: "running", transition_started_at: null,
          signature: signJob(parsed.data.id, run.id, next, config.token) })
        .eq("id", parsed.data.id).eq("run_id", request.runId);
      if (updateError) throw updateError;
      return { data: { state: "running", job: parsed.data,
        message: `Найдено авторов: ${selectedAuthors.length}. Собираем их Reels…` } };
    }
    if (request.stage === "profiles") {
      const { error: updateError } = await session.supabase.from("instagram_creators")
        .update({ last_collected_at: new Date().toISOString() }).eq("username", request.author);
      if (updateError) throw updateError;
    }
    if (request.stage === "research_profiles") {
      const collected = request.collected + videos.length;
      const totalSaved = request.saved + saved;
      const nextIndex = request.authorIndex + 1;
      const coauthors = coauthorsFromMatchingInstagramRows(rows,
        [request.hashtag, ...request.matchHashtags], request.matchPhrases)
        .filter((name) => !request.authors.includes(name))
        .slice(0, request.maxAuthors - request.authors.length);
      if (coauthors.length) {
        const { error: coauthorError } = await session.supabase.rpc("register_instagram_creators", {
          p_usernames: coauthors, p_source_hashtag: request.hashtag,
        });
        if (coauthorError) throw new ApifyInstagramError("Не удалось сохранить соавторов роликов.");
      }
      await session.supabase.from("instagram_creators")
        .update({ last_collected_at: new Date().toISOString() }).eq("username", request.authors[request.authorIndex]);
      const previous = { stage: request.stage, hashtag: request.hashtag, days: request.days,
        perAuthorLimit: request.perAuthorLimit, maxAuthors: request.maxAuthors,
        matchHashtags: request.matchHashtags, matchPhrases: request.matchPhrases };
      const next = { ...previous, authors: [...request.authors, ...coauthors], authorIndex: nextIndex,
        collected, saved: totalSaved };
      if (nextIndex < next.authors.length) {
        if (!await claimAdvance(session, parsed.data.id, request.runId)) return { data: { state: "running", job: parsed.data,
          message: "Другой запрос уже продолжает сбор…" } };
        const run = await startApifyRun(config, config.profileActorId,
          buildProfileReelsInput([next.authors[nextIndex]], next.days, next.perAuthorLimit));
        const { error: updateError } = await session.supabase.from("instagram_collection_jobs")
          .update({ request: next, run_id: run.id, status: "running", transition_started_at: null,
            signature: signJob(parsed.data.id, run.id, next, config.token) })
          .eq("id", parsed.data.id).eq("run_id", request.runId);
        if (updateError) throw updateError;
        return { data: { state: "running", job: parsed.data,
          message: `Проверено авторов: ${nextIndex} из ${next.authors.length}. Сохранено роликов: ${totalSaved}.` } };
      }
      const cutoff = new Date(Date.now() - request.days * 86_400_000).toISOString().slice(0, 10);
      const { data: matched, error: matchError } = await session.supabase.rpc("search_research_videos", {
        p_hashtags: Array.from(new Set([request.hashtag, ...request.matchHashtags]
          .map((value) => normalizeInstagramHashtag(value)).filter((value): value is string => !!value))),
        p_phrases: request.matchPhrases, p_from: cutoff, p_limit: 200,
      }).returns<VideoRow[]>();
      if (matchError) throw new ApifyInstagramError("Не удалось получить результаты из каталога. Проверьте миграции базы.");
      if (!Array.isArray(matched)) throw new ApifyInstagramError("Каталог вернул неизвестный формат результата.");
      const results = matched.map(toVideo);
      const { error: completeError } = await session.supabase.from("instagram_collection_jobs")
        .update({ status: "complete" }).eq("id", parsed.data.id);
      if (completeError) throw completeError;
      return { data: { state: "complete", kind: "research", videos: results,
        authors: request.authors.length, collected, saved: totalSaved } };
    }
    const { error: completeError } = await session.supabase.from("instagram_collection_jobs")
      .update({ status: "complete" }).eq("id", parsed.data.id);
    if (completeError) throw completeError;
    if (request.stage === "discovering") return { data: { state: "complete", kind: "creators",
      creators: await readCreators(session), found: authors.length, saved } };

    const cutoff = new Date(Date.now() - request.days * 86_400_000).toISOString();
    const normalizedHashtag = normalizeInstagramHashtag(request.hashtag);
    let query = session.supabase.from("videos").select(videoColumns)
      .eq("platform", "instagram").eq("author", request.author).eq("is_mock", false)
      .eq("catalog_removed", false).gte("published_at", cutoff)
      .order("views", { ascending: false, nullsFirst: false }).order("id").limit(200);
    if (normalizedHashtag) query = query.contains("hashtags", [normalizedHashtag]);
    const results = await query.returns<VideoRow[]>();
    if (results.error) throw results.error;
    return { data: { state: "complete", kind: "videos", author: request.author,
      videos: (results.data ?? []).map(toVideo), collected: videos.length, saved } };
  } catch (error) { return { error: message(error) }; }
}
