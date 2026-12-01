"use server";

import { z } from "zod";
import {
  ApifyInstagramError,
  apifyInstagramConfig,
  authorsFromVideos,
  buildHashtagDiscoveryInput,
  buildProfileReelsInput,
  normalizeApifyInstagramRows,
  readApifyDataset,
  readApifyRun,
  startApifyRun,
} from "@/lib/providers/apify-instagram";
import type { BulkVideo } from "@/lib/bulk-search";
import { platformVideoTitle, type Video } from "@/lib/videos";
import { searchCatalog, workspace } from "@/lib/workspace";

const requestSchema = z.object({
  hashtag: z.string().trim().min(2).max(81),
  days: z.number().int().min(1).max(365).default(90),
  seedLimit: z.number().int().min(10).max(200).default(100),
  maxAuthors: z.number().int().min(1).max(200).default(100),
  perAuthorLimit: z.number().int().min(1).max(200).default(100),
  topLimit: z.number().int().min(1).max(100).default(100),
});

const jobSchema = z.object({
  stage: z.enum(["discovering", "profiles"]),
  runId: z.string().regex(/^[A-Za-z0-9]{8,32}$/),
  request: requestSchema,
  authors: z.array(z.string().regex(/^[a-z0-9_.]{1,30}$/)).max(200).default([]),
  seedVideos: z.number().int().min(0).default(0),
  authorIndex: z.number().int().min(0).default(0),
  collected: z.number().int().min(0).default(0),
  saved: z.number().int().min(0).default(0),
});

export type InstagramCollectionRequest = z.infer<typeof requestSchema>;
export type InstagramCollectionJob = z.infer<typeof jobSchema>;
export type InstagramCollectionProgress = Readonly<{
  state: "running";
  job: InstagramCollectionJob;
  message: string;
}> | Readonly<{
  state: "complete";
  videos: Video[];
  authors: number;
  collected: number;
  saved: number;
}>;

export type InstagramCreator = Readonly<{
  username: string;
  discoveredFrom: string;
  lastSeenAt: string;
  lastCollectedAt: string | null;
}>;

type ActionResult<T> = { data: T } | { error: string };
const terminalFailures = new Set(["FAILED", "TIMED-OUT", "ABORTED"]);

async function editorWorkspace() {
  const session = await workspace();
  if (session.mode !== "team") throw new ApifyInstagramError("Войдите в рабочее пространство.");
  if (session.profile.role === "viewer") throw new ApifyInstagramError("Запуск сбора доступен администраторам и участникам.");
  return session;
}

async function saveVideos(session: Awaited<ReturnType<typeof editorWorkspace>>, videos: readonly BulkVideo[], sourceHashtag: string) {
  let saved = 0;
  for (const video of videos) {
    if (!video.url) continue;
    const description = (video.originalDescription ?? "").slice(0, 2_200);
    const firstLine = description.split(/\r?\n/, 1)[0]?.trim();
    const title = (video.originalTitle ?? firstLine ?? platformVideoTitle(video.platform)).slice(0, 120);
    const collected = await session.supabase.rpc("upsert_collected_instagram_video", {
      p_external_id: video.externalId,
      p_url: video.url,
      p_author: video.author ?? "",
      p_title: title || platformVideoTitle(video.platform),
      p_description: description,
      p_hashtags: (video.hashtags ?? []).slice(0, 30),
      p_published_at: video.publishedAt?.slice(0, 10) ?? null,
      p_views: video.views,
      p_likes: video.likes,
      p_source_hashtag: sourceHashtag.replace(/^#/, "").toLowerCase(),
    });
    if (!collected.error) {
      saved += 1;
      continue;
    }
    const { error } = await session.supabase.rpc("save_public_video", {
      p_platform: video.platform,
      p_external_id: video.externalId,
      p_url: video.url,
      p_author: video.author ?? "",
      p_title: title || platformVideoTitle(video.platform),
      p_description: description,
      p_hashtags: (video.hashtags ?? []).slice(0, 30),
      p_published_at: video.publishedAt?.slice(0, 10) ?? null,
      p_views: video.views,
      p_likes: video.likes,
      p_collection_id: null,
    });
    if (!error) saved += 1;
  }
  return saved;
}

function message(error: unknown) {
  return error instanceof ApifyInstagramError ? error.message : "Не удалось выполнить сбор Instagram.";
}

export async function listInstagramCreators(): Promise<ActionResult<InstagramCreator[]>> {
  try {
    const session = await editorWorkspace();
    const { data, error } = await session.supabase.from("instagram_creators")
      .select("username, discovered_from, last_seen_at, last_collected_at")
      .eq("active", true).order("last_seen_at", { ascending: false }).limit(500);
    if (error) throw error;
    return { data: (data ?? []).map((row) => ({
      username: row.username, discoveredFrom: row.discovered_from,
      lastSeenAt: row.last_seen_at, lastCollectedAt: row.last_collected_at,
    })) };
  } catch (error) {
    return { error: message(error) };
  }
}

export async function startInstagramCollection(input: unknown): Promise<ActionResult<InstagramCollectionProgress>> {
  const parsed = requestSchema.safeParse(input);
  if (!parsed.success) return { error: "Проверьте хэштег и ограничения сбора." };
  try {
    await editorWorkspace();
    const config = apifyInstagramConfig(process.env);
    if (!config) throw new ApifyInstagramError("В Cloudflare не найден APIFY_TOKEN.");
    const run = await startApifyRun(config, config.discoveryActorId,
      buildHashtagDiscoveryInput(parsed.data.hashtag, parsed.data.seedLimit));
    const job: InstagramCollectionJob = {
      stage: "discovering", runId: run.id, request: parsed.data, authors: [], seedVideos: 0,
      authorIndex: 0, collected: 0, saved: 0,
    };
    return { data: { state: "running", job, message: "Apify ищет стартовые публикации и авторов." } };
  } catch (error) {
    return { error: message(error) };
  }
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
    if (current.status !== "SUCCEEDED" || !current.datasetId) {
      return { data: { state: "running", job: parsed.data,
        message: parsed.data.stage === "discovering" ? "Ищем авторов…"
          : `Собираем Reels автора ${parsed.data.authorIndex + 1} из ${parsed.data.authors.length}…` } };
    }

    const rows = await readApifyDataset(config, current.datasetId);
    const videos = normalizeApifyInstagramRows(rows,
      parsed.data.stage === "discovering" ? "apify:hashtag" : "apify:profile-reels");
    if (parsed.data.stage === "discovering") {
      const saved = await saveVideos(session, videos, parsed.data.request.hashtag);
      const authors = authorsFromVideos(videos, parsed.data.request.maxAuthors);
      if (!authors.length) throw new ApifyInstagramError("Apify не нашёл авторов по этому хэштегу.");
      const run = await startApifyRun(config, config.profileActorId,
        buildProfileReelsInput([authors[0]], parsed.data.request.days, parsed.data.request.perAuthorLimit));
      const job: InstagramCollectionJob = {
        ...parsed.data, stage: "profiles", runId: run.id, authors, seedVideos: videos.length,
        authorIndex: 0, collected: videos.length, saved,
      };
      return { data: { state: "running", job, message: `Найдено ${authors.length} авторов. Собираем их Reels по очереди…` } };
    }

    const saved = await saveVideos(session, videos, parsed.data.request.hashtag);
    const collected = parsed.data.collected + videos.length;
    const totalSaved = parsed.data.saved + saved;
    const nextAuthor = parsed.data.authorIndex + 1;
    if (nextAuthor < parsed.data.authors.length) {
      const run = await startApifyRun(config, config.profileActorId,
        buildProfileReelsInput([parsed.data.authors[nextAuthor]], parsed.data.request.days,
          parsed.data.request.perAuthorLimit));
      const job: InstagramCollectionJob = { ...parsed.data, runId: run.id,
        authorIndex: nextAuthor, collected, saved: totalSaved };
      return { data: { state: "running", job,
        message: `Собрано авторов: ${nextAuthor} из ${parsed.data.authors.length}. Сохранено роликов: ${totalSaved}.` } };
    }
    const cutoff = new Date(Date.now() - parsed.data.request.days * 86_400_000).toISOString().slice(0, 10);
    const hashtag = parsed.data.request.hashtag.replace(/^#/, "");
    const results = await searchCatalog(session.supabase, {
      platform: "instagram", keywords: "", hashtags: `#${hashtag}`,
      from: cutoff, to: "", limit: parsed.data.request.topLimit,
      minViews: null, minLikes: null, sort: "views",
    });
    await session.supabase.from("search_jobs").insert({
      query: parsed.data.request, provider: "apify", result_count: results.length,
    });
    return { data: { state: "complete", videos: results, authors: parsed.data.authors.length,
      collected, saved: totalSaved } };
  } catch (error) {
    return { error: message(error) };
  }
}
