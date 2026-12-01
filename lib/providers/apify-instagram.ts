import { z } from "zod";
import { bulkVideoSchema, type BulkVideo } from "../bulk-search.ts";

const apiOrigin = "https://api.apify.com";
const defaultActor = "apify~instagram-scraper";
const defaultDiscoveryActor = defaultActor;
const usernamePattern = /^[a-z0-9_.]{1,30}$/;
const hashtagPattern = /^[\p{L}\p{M}\p{N}_]{1,80}$/u;

const runEnvelope = z.object({
  data: z.object({
    id: z.string().min(1),
    status: z.string().min(1),
    defaultDatasetId: z.string().min(1).optional(),
  }),
});

export type ApifyInstagramConfig = Readonly<{
  token: string;
  discoveryActorId: string;
  profileActorId: string;
}>;

export type ApifyRun = Readonly<{
  id: string;
  status: string;
  datasetId: string | null;
}>;

type Environment = Record<string, string | undefined>;
type JsonRecord = Record<string, unknown>;

export class ApifyInstagramError extends Error {}

export function apifyInstagramConfig(env: Environment): ApifyInstagramConfig | null {
  const token = env.APIFY_TOKEN?.trim() ?? "";
  if (!token) return null;
  return {
    token,
    discoveryActorId: env.KADR_APIFY_DISCOVERY_ACTOR_ID?.trim() || defaultDiscoveryActor,
    profileActorId: env.KADR_APIFY_PROFILE_ACTOR_ID?.trim() || defaultActor,
  };
}

export function normalizeInstagramHashtag(value: string): string | null {
  const hashtag = value.trim().normalize("NFC").replace(/^#/, "").toLowerCase();
  return hashtagPattern.test(hashtag) ? hashtag : null;
}

export function buildHashtagDiscoveryInput(hashtag: string, limit: number) {
  const normalized = normalizeInstagramHashtag(hashtag);
  if (!normalized) throw new ApifyInstagramError("Укажите один корректный хэштег.");
  return {
    directUrls: [`https://www.instagram.com/explore/tags/${encodeURIComponent(normalized)}/`],
    resultsType: "reels",
    resultsLimit: Math.max(1, Math.min(200, Math.trunc(limit))),
    skipPinnedPosts: true,
  };
}

export function buildProfileReelsInput(authors: readonly string[], days: number, perAuthorLimit: number) {
  const usernames = Array.from(new Set(authors.map((author) => author.trim().replace(/^@/, "").toLowerCase())
    .filter((author) => usernamePattern.test(author)))).slice(0, 200);
  if (!usernames.length) throw new ApifyInstagramError("В стартовой выдаче не найдено авторов.");
  const safeDays = Math.max(1, Math.min(365, Math.trunc(days)));
  const since = new Date(Date.now() - safeDays * 86_400_000).toISOString().slice(0, 10);
  return {
    directUrls: usernames.map((username) => `https://www.instagram.com/${username}/`),
    resultsType: "reels",
    resultsLimit: Math.max(1, Math.min(200, Math.trunc(perAuthorLimit))),
    onlyPostsNewerThan: since,
    skipPinnedPosts: true,
  };
}

function object(value: unknown): JsonRecord | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonRecord : null;
}

function text(...values: unknown[]): string | null {
  for (const value of values) if (typeof value === "string" && value.trim()) return value.trim();
  return null;
}

function count(...values: unknown[]): number | null {
  for (const value of values) {
    if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return value;
    if (typeof value === "string" && /^\d+$/.test(value)) return Number(value);
  }
  return null;
}

function isoDate(...values: unknown[]): string | null {
  for (const value of values) {
    const timestamp = typeof value === "number" ? value * 1_000 : Date.parse(String(value ?? ""));
    if (Number.isFinite(timestamp)) return new Date(timestamp).toISOString();
  }
  return null;
}

function rowHashtags(row: JsonRecord, caption: string | null): string[] | null {
  const provided = Array.isArray(row.hashtags) ? row.hashtags : [];
  const extracted = Array.from(caption?.matchAll(/#([\p{L}\p{M}\p{N}_]+)/gu) ?? [], (match) => match[1]);
  const values = [...provided, ...extracted].flatMap((value) => {
    const normalized = typeof value === "string" ? normalizeInstagramHashtag(value) : null;
    return normalized ? [normalized] : [];
  });
  return values.length ? Array.from(new Set(values)).slice(0, 100) : null;
}

export function normalizeApifyInstagramRow(value: unknown, source = "apify:instagram"): BulkVideo | null {
  const row = object(value);
  if (!row) return null;
  const shortcode = text(row.shortCode, row.shortcode, row.code);
  const author = text(row.ownerUsername, row.username, object(row.owner)?.username);
  if (!shortcode || !author || !usernamePattern.test(author.toLowerCase())) return null;
  const productType = text(row.productType, row.product_type)?.toLowerCase();
  const type = text(row.type, row.mediaType, row.media_type)?.toLowerCase();
  const rawUrl = text(row.postUrl, row.url, row.permalink);
  const looksLikeVideo = productType === "clips" || type === "video" || rawUrl?.includes("/reel/");
  if (!looksLikeVideo) return null;
  const caption = text(row.caption);
  const parsed = bulkVideoSchema.safeParse({
    platform: "instagram",
    source,
    externalId: shortcode,
    url: `https://www.instagram.com/reel/${shortcode}/`,
    author: author.toLowerCase(),
    originalTitle: caption?.split(/\r?\n/, 1)[0]?.slice(0, 300) ?? null,
    originalDescription: caption?.slice(0, 5_000) ?? null,
    publishedAt: isoDate(row.timestamp, row.takenAt, row.taken_at, row.createdAt, row.created_at),
    views: count(row.videoPlayCount, row.playCount, row.igPlayCount, row.videoViewCount, row.views),
    likes: count(row.likesCount, row.likeCount, row.likes),
    comments: count(row.commentsCount, row.commentCount, row.comments),
    hashtags: rowHashtags(row, caption),
    fetchedAt: new Date().toISOString(),
  });
  return parsed.success ? parsed.data : null;
}

export function normalizeApifyInstagramRows(rows: readonly unknown[], source?: string): BulkVideo[] {
  const videos = new Map<string, BulkVideo>();
  for (const row of rows) {
    const video = normalizeApifyInstagramRow(row, source);
    if (video) videos.set(video.externalId, video);
  }
  return [...videos.values()];
}

export function authorsFromVideos(videos: readonly BulkVideo[], limit = 200): string[] {
  return Array.from(new Set(videos.flatMap((video) => video.author ? [video.author.toLowerCase()] : []))).slice(0, limit);
}

export function filterInstagramPool(videos: readonly BulkVideo[], hashtag: string, days: number): BulkVideo[] {
  const normalized = normalizeInstagramHashtag(hashtag);
  if (!normalized) throw new ApifyInstagramError("Укажите один корректный хэштег.");
  const cutoff = Date.now() - Math.max(1, Math.min(365, Math.trunc(days))) * 86_400_000;
  return videos.filter((video) => video.hashtags?.includes(normalized)
      && video.publishedAt !== null && Date.parse(video.publishedAt) >= cutoff)
    .sort((a, b) => (b.views ?? -1) - (a.views ?? -1)
      || (b.likes ?? -1) - (a.likes ?? -1)
      || (b.publishedAt ?? "").localeCompare(a.publishedAt ?? ""));
}

async function apifyJson(config: ApifyInstagramConfig, path: string, init?: RequestInit): Promise<unknown> {
  const response = await fetch(`${apiOrigin}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${config.token}`, Accept: "application/json", ...init?.headers },
    cache: "no-store",
    signal: AbortSignal.timeout(25_000),
  }).catch(() => { throw new ApifyInstagramError("Apify недоступен. Попробуйте ещё раз."); });
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = text(object(object(body)?.error)?.message)?.slice(0, 300);
    throw new ApifyInstagramError(`Apify вернул ошибку ${response.status}.${detail ? ` ${detail.replaceAll(config.token, "[скрыто]")}` : ""}`);
  }
  return body;
}

export async function startApifyRun(config: ApifyInstagramConfig, actorId: string, input: object): Promise<ApifyRun> {
  const body = await apifyJson(config, `/v2/acts/${encodeURIComponent(actorId)}/runs?maxTotalChargeUsd=5`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  const parsed = runEnvelope.safeParse(body);
  if (!parsed.success) throw new ApifyInstagramError("Apify не вернул идентификатор запуска.");
  return { id: parsed.data.data.id, status: parsed.data.data.status,
    datasetId: parsed.data.data.defaultDatasetId ?? null };
}

export async function readApifyRun(config: ApifyInstagramConfig, runId: string): Promise<ApifyRun> {
  if (!/^[A-Za-z0-9]{8,32}$/.test(runId)) throw new ApifyInstagramError("Некорректный идентификатор запуска Apify.");
  const parsed = runEnvelope.safeParse(await apifyJson(config, `/v2/actor-runs/${runId}`));
  if (!parsed.success) throw new ApifyInstagramError("Apify вернул неизвестный статус запуска.");
  return { id: parsed.data.data.id, status: parsed.data.data.status,
    datasetId: parsed.data.data.defaultDatasetId ?? null };
}

export async function readApifyDataset(config: ApifyInstagramConfig, datasetId: string, limit = 10_000): Promise<unknown[]> {
  if (!/^[A-Za-z0-9]{8,32}$/.test(datasetId)) throw new ApifyInstagramError("Некорректный набор данных Apify.");
  const rows: unknown[] = [];
  const maximum = Math.max(1, Math.min(10_000, Math.trunc(limit)));
  while (rows.length < maximum) {
    const pageSize = Math.min(1_000, maximum - rows.length);
    const body = await apifyJson(config,
      `/v2/datasets/${datasetId}/items?clean=true&format=json&offset=${rows.length}&limit=${pageSize}`);
    if (!Array.isArray(body)) throw new ApifyInstagramError("Apify вернул неизвестный формат набора данных.");
    rows.push(...body);
    if (body.length < pageSize) break;
  }
  return rows;
}

// Discovery includes image posts and carousel owners, even though only videos enter the catalog.
export function authorsFromInstagramRows(rows: readonly unknown[]): string[] {
  return Array.from(new Set(rows.flatMap((value) => {
    const row = object(value);
    if (!row) return [];
    const author = text(row.ownerUsername, row.username, object(row.owner)?.username)?.toLowerCase();
    return author && usernamePattern.test(author) ? [author] : [];
  })));
}

export function coauthorsFromMatchingInstagramRows(rows: readonly unknown[], hashtags: readonly string[], phrases: readonly string[]): string[] {
  const wanted = new Set(hashtags.map(normalizeInstagramHashtag).filter((value): value is string => !!value));
  const words = phrases.map((value) => value.trim().toLowerCase()).filter((value) => value.length >= 2);
  const found = new Set<string>();
  for (const value of rows) {
    const row = object(value);
    if (!row) continue;
    const caption = text(row.caption) ?? "";
    const tags = rowHashtags(row, caption) ?? [];
    if (!tags.some((tag) => wanted.has(tag)) && !words.some((phrase) => caption.toLowerCase().includes(phrase))) continue;
    for (const field of [row.coauthorProducers, row.coauthors, row.collaborators]) {
      if (!Array.isArray(field)) continue;
      for (const candidate of field) {
        const name = text(candidate, object(candidate)?.username)?.toLowerCase();
        if (name && usernamePattern.test(name)) found.add(name);
      }
    }
  }
  return [...found];
}
