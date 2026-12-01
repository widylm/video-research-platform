"use server";

import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import {
  ApifyInstagramError, apifyInstagramConfig, authorsFromInstagramRows, buildHashtagDiscoveryInput,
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
const authorRequest = z.object({
  author: username, days: z.number().int().min(1).max(365),
  perAuthorLimit: z.number().int().min(1).max(200).default(100), hashtag: optionalHashtag,
  force: z.boolean().default(false),
});
const jobSchema = z.discriminatedUnion("stage", [
  z.object({ stage: z.literal("discovering"), runId: z.string().regex(/^[A-Za-z0-9]{8,32}$/),
    hashtag, seedLimit: z.number().int().min(10).max(200) }),
  z.object({ stage: z.literal("profiles"), runId: z.string().regex(/^[A-Za-z0-9]{8,32}$/),
    author: username, days: z.number().int().min(1).max(365),
    perAuthorLimit: z.number().int().min(1).max(200), hashtag: optionalHashtag }),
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
  state: "complete"; kind: "videos"; author: string; videos: Video[]; collected: number; saved: number; cached?: boolean;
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
  const { data, error } = await session.supabase.from("instagram_creators")
    .select("username, discovered_from, discovered_hashtags, first_seen_at, last_seen_at, last_collected_at")
    .eq("active", true).order("last_seen_at", { ascending: false }).limit(500);
  if (error) throw error;
  return (data ?? []).map((row) => ({ username: row.username, discoveredFrom: row.discovered_from, hashtags: row.discovered_hashtags ?? [],
    firstSeenAt: row.first_seen_at, lastSeenAt: row.last_seen_at, lastCollectedAt: row.last_collected_at }));
}

async function saveVideos(session: Awaited<ReturnType<typeof editorWorkspace>>, videos: readonly BulkVideo[]) {
  let saved = 0;
  for (let offset = 0; offset < videos.length; offset += 10) {
    const results = await Promise.all(videos.slice(offset, offset + 10).map(async (video) => {
      if (!video.url || !video.author) return false;
      const description = (video.originalDescription ?? "").slice(0, 2_200);
      const firstLine = description.split(/\r?\n/, 1)[0]?.trim();
      const title = (video.originalTitle ?? firstLine ?? platformVideoTitle(video.platform)).slice(0, 120)
        || platformVideoTitle(video.platform);
      const collected = await session.supabase.rpc("save_author_profile_video", {
        p_platform: "instagram", p_external_id: video.externalId, p_url: video.url, p_author: video.author, p_title: title,
        p_description: description, p_hashtags: (video.hashtags ?? []).slice(0, 30),
        p_published_at: video.publishedAt, p_views: video.views, p_plays: null,
        p_likes: video.likes, p_comments: video.comments,
      });
      if (collected.error) throw new ApifyInstagramError("Не все ролики сохранены. Повторите проверку задания: уже записанные ролики не создадут дубли.");
      return true;
    }));
    saved += results.filter(Boolean).length;
  }
  return saved;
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

export async function collectInstagramAuthorVideos(input: unknown): Promise<ActionResult<InstagramCollectionProgress>> {
  const parsed = authorRequest.safeParse(input);
  if (!parsed.success) return { error: "Выберите автора, период и корректный хэштег." };
  try {
    const session = await editorWorkspace();
    const { data: active } = await session.supabase.from("instagram_collection_jobs").select("id")
      .eq("status", "running").contains("request", { stage: "profiles", author: parsed.data.author }).limit(1).maybeSingle();
    if (active) return { data: { state: "running", job: { id: active.id }, message: `Продолжаем сбор Reels @${parsed.data.author}…` } };
    const { data: cached } = await session.supabase.from("catalog_authors")
      .select("last_profile_collected_at,last_profile_period_days")
      .eq("platform", "instagram").eq("username", parsed.data.author).maybeSingle();
    if (!parsed.data.force && cached?.last_profile_collected_at
      && Date.now() - Date.parse(cached.last_profile_collected_at) < 86_400_000
      && (cached.last_profile_period_days ?? 0) >= parsed.data.days) {
      return { data: { state: "complete", kind: "videos", author: parsed.data.author,
        videos: [], collected: 0, saved: 0, cached: true } };
    }
    const { force: _force, ...request } = parsed.data;
    void _force;
    return { data: await startCollection({ stage: "profiles", ...request }) };
  }
  catch (error) { return { error: message(error) }; }
}

export async function pendingInstagramCollections(): Promise<ActionResult<InstagramCollectionJob[]>> {
  try {
    const session = await editorWorkspace();
    const { data, error } = await session.supabase.from("instagram_collection_jobs").select("id")
      .eq("status", "running").order("created_at").limit(20);
    if (error) throw error;
    return { data: data ?? [] };
  } catch (error) { return { error: message(error) }; }
}

export async function pendingInstagramProfileCollections(): Promise<ActionResult<Array<InstagramCollectionJob & { author: string; days: number }>>> {
  try {
    const session = await editorWorkspace();
    const { data, error } = await session.supabase.from("instagram_collection_jobs")
      .select("id, request").eq("status", "running")
      .contains("request", { stage: "profiles" }).order("created_at", { ascending: false }).limit(10);
    if (error) throw error;
    return { data: (data ?? []).flatMap((row) => {
      const request = row.request as { author?: unknown; days?: unknown };
      return typeof request.author === "string" && typeof request.days === "number"
        ? [{ id: row.id, author: request.author, days: request.days }] : [];
    }) };
  } catch (error) { return { error: message(error) }; }
}

export async function pollInstagramCollection(input: unknown): Promise<ActionResult<InstagramCollectionProgress>> {
  const parsed = z.object({ id: z.uuid() }).safeParse(input);
  if (!parsed.success) return { error: "Состояние задания повреждено." };
  try {
    const session = await editorWorkspace();
    const { data: stored, error } = await session.supabase.from("instagram_collection_jobs")
      .select("request, run_id, signature").eq("id", parsed.data.id).single();
    if (error || !stored) throw new ApifyInstagramError("Задание недоступно.");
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
      message: request.stage === "discovering" ? "Ищем авторов…" : `Собираем Reels @${request.author}…` } };
    const rows = await readApifyDataset(config, current.datasetId);
    const videos = normalizeApifyInstagramRows(rows,
      request.stage === "discovering" ? "apify:hashtag" : "apify:profile-reels");
    const authors = authorsFromInstagramRows(rows);
    const { error: creatorsError } = await session.supabase.rpc("register_instagram_creators", {
      p_usernames: authors, p_source_hashtag: request.hashtag || "profile",
    });
    if (creatorsError) throw new ApifyInstagramError("Не удалось сохранить библиотеку авторов. Повторите проверку задания.");
    const saved = await saveVideos(session, videos);
    if (request.stage === "profiles") {
      const { error: updateError } = await session.supabase.from("instagram_creators")
        .update({ last_collected_at: new Date().toISOString() }).eq("username", request.author);
      if (updateError) throw updateError;
      const { error: markerError } = await session.supabase.rpc("mark_author_profile_collected", {
        p_platform: "instagram", p_username: request.author, p_days: request.days,
      });
      if (markerError) throw markerError;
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
