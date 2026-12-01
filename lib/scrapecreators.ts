import { exactHashtag, type ApifyJob, type SearchPeriod } from "./apify.ts";

export const scrapeCreatorsRunPrefix = "scrapecreators:";

export const missingScrapeCreators = "Серверу недоступен ScrapeCreators. Обратитесь к администратору.";
const pageTimeoutMs = 60_000;
const dateWindows: Record<SearchPeriod, string> = { "24h": "this-week", "7d": "this-month", "10d": "this-month", "30d": "last-3-months" };
const instagramExpandedWindows = { 7: "last-week", 30: "last-month", 90: "last-year" } as const;
type Search = Pick<ApifyJob, "platform" | "keyword" | "period" | "createdAt">;

export class ScrapeCreatorsError extends Error {
  readonly status: number;

  constructor(status: number) {
    super("ScrapeCreators request failed.");
    this.status = status;
  }
}

export async function scrapeCreatorsPage(key: string, search: Search, cursor: string | null, windowDays?: ApifyJob["scrapeWindowDays"], request: typeof fetch = fetch) {
  const instagram = search.platform === "instagram";
  const tag = exactHashtag(search.keyword);
  const url = new URL(`/v1/${search.platform}/search/${tag ? "hashtag" : "keyword"}`, "https://api.scrapecreators.com");
  if (tag) url.searchParams.set("hashtag", tag);
  else url.searchParams.set("query", search.keyword);
  if (cursor) url.searchParams.set("cursor", cursor);
  if (instagram) {
    url.searchParams.set("media_type", "reels");
    url.searchParams.set("date_posted", windowDays ? instagramExpandedWindows[windowDays]
      : search.period === "30d" || search.period === "10d" ? "last-month" : "last-week");
  } else {
    url.searchParams.set("trim", "true");
    if (!tag) {
      url.searchParams.set("date_posted", dateWindows[search.period]);
      url.searchParams.set("sort_by", "date-posted");
    }
  }

  const response = await request(url, {
    headers: { "x-api-key": key }, redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(pageTimeoutMs),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new ScrapeCreatorsError(response.status);
  }
  if (!response.body) throw new ScrapeCreatorsError(502);
  return response.body;
}
