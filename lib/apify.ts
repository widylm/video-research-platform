import type { Platform, Video } from "./videos";

export const apifyPilotLimit = 10;
export const apifyMaxAmount = 500;
export const searchAmounts = [10, 50, 100, 200, apifyMaxAmount] as const;
export type SearchAmount = (typeof searchAmounts)[number];
export const periodDays = { "24h": 1, "7d": 7, "10d": 10, "30d": 30 } as const;
export const searchPeriodValues = ["24h", "7d", "10d", "30d"] as const;
export type SearchPeriod = (typeof searchPeriodValues)[number];
export const searchPeriodLabels: Record<SearchPeriod, string> = { "24h": "24 часа", "7d": "7 дней", "10d": "10 дней", "30d": "Месяц" };

export type SearchThresholds = { reach?: number; likes?: number; comments?: number };
export type BulkSearchQuery = { platform: Platform; keyword: string; period: SearchPeriod; limit: SearchAmount; thresholds: SearchThresholds };
export type CatalogSaveResult = { saved: { externalId: string; id: string }[] };

export function parseBulkSearchQuery(value: unknown): BulkSearchQuery | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const fields = value as Record<string, unknown>;
  const { platform, keyword, period, limit, thresholds = {} } = fields;
  if (Object.keys(fields).some((field) => !["platform", "keyword", "period", "limit", "thresholds"].includes(field))
    || (platform !== "tiktok" && platform !== "instagram") || typeof keyword !== "string"
    || !searchPeriodValues.includes(period as SearchPeriod) || typeof limit !== "number"
    || !searchAmounts.includes(limit as SearchAmount)) return null;
  const query = keyword.trim();
  if (!query || query.length > 200 || !/^[^\u0000-\u001f\u007f]+$/u.test(query)) return null;
  if (!thresholds || typeof thresholds !== "object" || Array.isArray(thresholds)
    || Object.entries(thresholds).some(([key, amount]) => !["reach", "likes", "comments"].includes(key)
      || !Number.isSafeInteger(amount) || amount < 0)) return null;
  return { platform, keyword: query, period: period as SearchPeriod, limit: limit as SearchAmount, thresholds };
}

export type ApifyJob = {
  id: string;
  status: "starting" | "running" | "importing" | "succeeded" | "failed";
  createdAt: string;
  platform: Platform;
  keyword: string;
  review?: boolean;
  period: SearchPeriod;
  limit: SearchAmount;
  processedCount: number;
  savedCount: number;
  saveTarget: number;
  foundCount: number | null;
  receivedCount: number | null;
  newCount: number | null;
  pageLimit?: number;
  pageLimitReached?: boolean;
  scrapeWindowDays?: 7 | 30 | 90 | null;
  coregent?: "searching" | "importing" | null;
  error: string | null;
};

export type SearchState = { dailyRemaining: number; monthlyLimit: number; job: ApifyJob | null };
export type SearchStatus = { job: ApifyJob; videos?: Video[] };

export function scrapeCreatorsPageLimit(platform: Platform, amount: SearchAmount) {
  if (platform === "instagram") return 11;
  return amount === apifyMaxAmount ? 30 : 10;
}

export function exactHashtag(keyword: string) {
  return /^#([\p{L}\p{N}_]{1,64})$/u.exec(keyword.trim().normalize("NFC"))?.[1]?.toLowerCase();
}

export function usesScrapeCreators(platform: Platform) {
  return platform === "tiktok";
}

export const maxChargeUsd = 0.5;
export const coregentOptInHeader = "X-Kadr-Coregent";
export const scrapeExpandedWeekHeader = "X-Kadr-Expand-Week";
export const expandedWeekPageBudget = 33;
export const actorTimeoutSeconds = 300;
export const tiktokActor = "socialcrawler~tiktok-scraper";
export const instagramActor = "automation_craft~instagram-reels-search-scraper";
export const instagramStatusRows = 2;
export const apifyPageSize = 6;
const apifyOrigin = "https://api.apify.com";

export function candidateLimit(limit: SearchAmount) {
  // The actor provides no date filter. Check a wider sample for searches of 50 or 100.
  return limit === apifyPilotLimit ? limit : Math.max(200, limit);
}

export function estimateTikTokCost(limit: SearchAmount) {
  // Discovery results at $0.40/1,000 and up to $0.001 for the start event.
  return costForCandidates(candidateLimit(limit));
}

function costForCandidates(candidates: number) {
  return (1000 + candidates * 400) / 1_000_000;
}

export function estimateInstagramCost(limit: SearchAmount) {
  return (7500 + 420 + 510 * limit) / 1_000_000;
}

export function instagramInput(keyword: string, limit: number, period: SearchPeriod, createdAt: string, thresholds: SearchThresholds = {}) {
  const postedSince = new Date(Date.parse(createdAt) - periodDays[period] * 86_400_000).toISOString().slice(0, 10);
  return { keywords: [keyword], maxReelsPerKeyword: limit, maxReels: limit,
    postedSince, sortBy: "newest", includeDetails: true, searchRelatedKeywords: 0,
    requireKeywordMatch: Boolean(exactHashtag(keyword)),
    minPlays: thresholds.reach, minLikes: thresholds.likes, minComments: thresholds.comments };
}

export function tiktokInput(keyword: string, candidates: number) {
  const tag = /^#([\p{L}\p{N}_]{1,64})$/u.exec(keyword.normalize("NFC"))?.[1];
  return { endpoint: "search", targets: [tag ?? keyword], limit: candidates, maxTotalResults: candidates };
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

type Run = { id: string; status: string; datasetId: string | null };
const apifyId = /^[A-Za-z0-9]{1,64}$/;
const apifyRunStates = new Set([
  "READY", "RUNNING", "SUCCEEDED", "FAILED", "TIMING-OUT", "TIMED-OUT", "ABORTING", "ABORTED",
]);

export class ApifyHttpError extends Error {
  readonly status: number;

  constructor(status: number) {
    super("Apify returned an HTTP error.");
    this.status = status;
  }
}

export function createApifyClient(token: string, request: typeof fetch = fetch) {
  async function getResponse(path: string, params?: URLSearchParams, body?: unknown) {
    const url = new URL(path, apifyOrigin);
    if (params) url.search = params.toString();
    const response = await request(url, {
      method: body === undefined ? "GET" : "POST",
      headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(6_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new ApifyHttpError(response.status);
    }
    return response;
  }

  function parseRun(payload: unknown): Run {
    const row = record(record(payload)?.data);
    if (typeof row?.id !== "string" || !apifyId.test(row.id)
      || typeof row.status !== "string" || !apifyRunStates.has(row.status)) throw new Error("Invalid Apify run.");
    const datasetId = row.defaultDatasetId;
    return { id: row.id, status: row.status, datasetId: typeof datasetId === "string" && apifyId.test(datasetId) ? datasetId : null };
  }

  return {
    async start(keyword: string, limit: number, instagram?: { period: SearchPeriod; createdAt: string; thresholds?: SearchThresholds }) {
      const actor = instagram ? instagramActor : tiktokActor;
      const input = instagram ? instagramInput(keyword, limit, instagram.period, instagram.createdAt, instagram.thresholds) : tiktokInput(keyword, limit);
      return parseRun(await (await getResponse(`/v2/acts/${actor}/runs`, new URLSearchParams({
        waitForFinish: "0",
        timeout: String(actorTimeoutSeconds),
        maxTotalChargeUsd: String(maxChargeUsd),
      }), input)).json());
    },
    async startCoregent(job: ApifyJob, thresholds: SearchThresholds) {
      const hashtag = exactHashtag(job.keyword);
      if (!hashtag) throw new Error("Invalid Instagram hashtag.");
      const created = Date.parse(job.createdAt);
      const input = {
        hashtags: [hashtag], maxResultsPerHashtag: job.limit, contentTypes: ["REELS"], sort: "RECENT",
        postsNewerThan: new Date(created - periodDays[job.period] * 86_400_000).toISOString().slice(0, 10),
        minLikes: thresholds.likes, minComments: thresholds.comments,
        includeMediaUrls: false, includeAudio: false, includeLocation: false,
      };
      return parseRun(await (await getResponse("/v2/acts/coregent~instagram-hashtag-scraper/runs", new URLSearchParams({
        waitForFinish: "0", timeout: String(actorTimeoutSeconds), maxTotalChargeUsd: String(maxChargeUsd),
      }), input)).json());
    },
    async status(id: string) {
      if (!apifyId.test(id)) throw new Error("Invalid Apify run ID.");
      const run = parseRun(await (await getResponse(`/v2/actor-runs/${id}`)).json());
      if (run.id !== id) throw new Error("Unexpected Apify run ID.");
      return run;
    },
    async items(datasetId: string, offset: number, limit: number, platform: Platform = "tiktok", coregent = false) {
      if (!apifyId.test(datasetId)) throw new Error("Invalid Apify dataset ID.");
      const maxOffset = apifyMaxAmount + (platform === "instagram" ? instagramStatusRows : 0);
      if (!Number.isInteger(offset) || offset < 0 || offset >= maxOffset
        || !Number.isInteger(limit) || limit < 1 || limit > 40) throw new Error("Invalid Apify page.");
      const result = await getResponse(`/v2/datasets/${datasetId}/items`, new URLSearchParams({
        offset: String(offset), limit: String(limit), format: "json",
        fields: coregent ? "rowType,status,url,contentType,owner,caption,timestamp,hashtags,videoViewCount,videoPlayCount,likesCount,likesHidden,commentsCount"
          : platform === "instagram" ? "type,url,owner,caption,postedAt,hashtags,playCount,likeCount,likesHidden,commentCount"
          : "webVideoUrl,author,play_count,digg_count,comment_count,createTimeISO,title",
      }));
      const totalHeader = result.headers.get("X-Apify-Pagination-Total");
      const total = totalHeader === null ? null : Number(totalHeader);
      if (!result.body || (total !== null && (!Number.isSafeInteger(total) || total < offset))) {
        await result.body?.cancel();
        throw new Error("Invalid Apify dataset page.");
      }
      return { body: result.body, total };
    },
  };
}
