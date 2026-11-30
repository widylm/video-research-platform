"use server";

import { z } from "zod";
import {
  ApifyInstagramError, apifyInstagramConfig, authorsFromVideos, buildHashtagDiscoveryInput,
  buildProfileReelsInput, normalizeApifyInstagramRows, normalizeInstagramHashtag,
  readApifyDataset, readApifyRun, startApifyRun,
} from "@/lib/providers/apify-instagram";
import type { BulkVideo } from "@/lib/bulk-search";
import { platformVideoTitle, type Video } from "@/lib/videos";
import { searchCatalog, workspace } from "@/lib/workspace";

const username = z.string().trim().toLowerCase().regex(/^[a-z0-9_.]{1,30}$/);
const hashtag = z.string().trim().min(2).max(81);
const optionalHashtag = z.string().trim().max(81).default("");
const discoveryRequest = z.object({ hashtag, seedLimit: z.number().int().min(10).max(200).default(100) });
const authorRequest = z.object({
  author: username, days: z.number().int().min(1).max(365),
  perAuthorLimit: z.number().int().min(1).max(200).default(100), hashtag: optionalHashtag,
});
const jobSchema = z.discriminatedUnion("stage", [
  z.object({ stage: z.literal("discovering"), runId: z.string().regex(/^[A-Za-z0-9]{8,32}$/),
    hashtag, seedLimit: z.number().int().min(10).max(200) }),
  z.object({ stage: z.literal("profiles"), runId: z.string().regex(/^[A-Za-z0-9]{8,32}$/),
    author: username, days: z.number().int().min(1).max(365),
    perAuthorLimit: z.number().int().min(1).max(200), hashtag: optionalHashtag }),
]);

export type InstagramCreator = Readonly<{
  username: string; discoveredFrom: string; firstSeenAt: string;
  lastSeenAt: string; lastCollectedAt: string | null;
}>;
export type InstagramCollectionJob = z.infer<typeof jobSchema>;
export type InstagramCollectionProgress = Readonly<{
  state: "running"; job: InstagramCollectionJob; message: string;
}> | Readonly<{
  state: "complete"; kind: "creators"; creators: InstagramCreator[]; found: number; saved: number;
}> | Readonly<{
  state: "complete"; kind: "videos"; author: string; videos: Video[]; collected: number; saved: number;
}>;

type ActionResult<T> = { data: T } | { error: string };
const terminalFailures = new Set(["FAILED", "TIMED-OUT", "ABORTED"]);

async function editorWorkspace() {
  const session = await workspace();
  if (session.mode !== "team") throw new ApifyInstagramError("Войдите в рабочее пространство.");
  if (session.profile.role === "viewer") throw new ApifyInstagramError("Сбор доступен администраторам и участникам.");
  return session;
}

async function readCreators(session: Awaited<ReturnType<typeof editorWorkspace>>): Promise<InstagramCreator[]> {
  const { data, error } = await session.supabase.from("instagram_creators")
    .select("username, discovered_from, first_seen_at, last_seen_at, last_collected_at")
    .eq("active", true).order("last_seen_at", { ascending: false }).limit(500);
  if (error) throw error;
  return (data ?? []).map((row) => ({ username: row.username, discoveredFrom: row.discovered_from,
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
      if (!collected.error) return true;
      const fallback = await session.supabase.rpc("save_public_video", {
        p_platform: "instagram", p_external_id: video.externalId, p_url: video.url,
        p_author: video.author, p_title: title, p_description: description,
        p_hashtags: (video.hashtags ?? []).slice(0, 30),
        p_published_at: video.publishedAt?.slice(0, 10) ?? null,
        p_views: video.views, p_likes: video.likes, p_collection_id: null,
      });
      return !fallback.error;
    }));
    saved += results.filter(Boolean).length;
  }
  return saved;
}

function message(error: unknown) {
  return error instanceof ApifyInstagramError ? error.message : "Не удалось выполнить сбор Instagram.";
}

export async function listInstagramCreators(): Promise<ActionResult<InstagramCreator[]>> {
  try { return { data: await readCreators(await editorWorkspace()) }; }
  catch (error) { return { error: message(error) }; }
}

export async function discoverInstagramCreators(input: unknown): Promise<ActionResult<InstagramCollectionProgress>> {
  const parsed = discoveryRequest.safeParse(input);
  if (!parsed.success) return { error: "Укажите один хэштег и лимит от 10 до 200." };
  try {
    await editorWorkspace();
    const config = apifyInstagramConfig(process.env);
    if (!config) throw new ApifyInstagramError("В Cloudflare не найден APIFY_TOKEN.");
    const run = await startApifyRun(config, config.discoveryActorId,
      buildHashtagDiscoveryInput(parsed.data.hashtag, parsed.data.seedLimit));
    return { data: { state: "running", job: { stage: "discovering", runId: run.id, ...parsed.data },
      message: "Apify ищет публикации и авторов по хэштегу…" } };
  } catch (error) { return { error: message(error) }; }
}

export async function collectInstagramAuthorVideos(input: unknown): Promise<ActionResult<InstagramCollectionProgress>> {
  const parsed = authorRequest.safeParse(input);
  if (!parsed.success) return { error: "Выберите автора, период и лимит роликов." };
  try {
    await editorWorkspace();
    const config = apifyInstagramConfig(process.env);
    if (!config) throw new ApifyInstagramError("В Cloudflare не найден APIFY_TOKEN.");
    const run = await startApifyRun(config, config.profileActorId,
      buildProfileReelsInput([parsed.data.author], parsed.data.days, parsed.data.perAuthorLimit));
    return { data: { state: "running", job: { stage: "profiles", runId: run.id, ...parsed.data },
      message: `Собираем Reels @${parsed.data.author}…` } };
  } catch (error) { return { error: message(error) }; }
}

export async function pollInstagramCollection(input: unknown): Promise<ActionResult<InstagramCollectionProgress>> {
  const parsed = jobSchema.safeParse(input);
  if (!parsed.success) return { error: "Состояние задания повреждено. Запустите сбор заново." };
  try {
    const session = await editorWorkspace();
    const config = apifyInstagramConfig(process.env);
    if (!config) throw new ApifyInstagramError("В Cloudflare не найден APIFY_TOKEN.");
    const current = await readApifyRun(config, parsed.data.runId);
    if (terminalFailures.has(current.status)) throw new ApifyInstagramError(`Apify остановил задание: ${current.status}.`);
    if (current.status !== "SUCCEEDED" || !current.datasetId) return { data: { state: "running", job: parsed.data,
      message: parsed.data.stage === "discovering" ? "Ищем авторов…" : `Собираем Reels @${parsed.data.author}…` } };

    const videos = normalizeApifyInstagramRows(await readApifyDataset(config, current.datasetId),
      parsed.data.stage === "discovering" ? "apify:hashtag" : "apify:profile-reels");
    if (parsed.data.stage === "discovering") {
      const found = authorsFromVideos(videos).length;
      const saved = await saveVideos(session, videos, parsed.data.hashtag);
      return { data: { state: "complete", kind: "creators", creators: await readCreators(session), found, saved } };
    }

    const saved = await saveVideos(session, videos, parsed.data.hashtag || "profile");
    const cutoff = new Date(Date.now() - parsed.data.days * 86_400_000).toISOString().slice(0, 10);
    const normalizedHashtag = normalizeInstagramHashtag(parsed.data.hashtag);
    const results = await searchCatalog(session.supabase, {
      platform: "instagram", keywords: parsed.data.author,
      hashtags: normalizedHashtag ? `#${normalizedHashtag}` : "", from: cutoff, to: "", limit: 100,
      minViews: null, minLikes: null, sort: "views",
    });
    await session.supabase.from("search_jobs").insert({ query: parsed.data, provider: "apify", result_count: results.length });
    return { data: { state: "complete", kind: "videos", author: parsed.data.author,
      videos: results, collected: videos.length, saved } };
  } catch (error) { return { error: message(error) }; }
}
