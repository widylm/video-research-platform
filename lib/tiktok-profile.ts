export type TikTokProfileVideo = {
  externalId: string;
  url: string;
  author: string;
  title: string;
  description: string;
  hashtags: string[];
  publishedAt: string;
  views: number | null;
  likes: number | null;
  comments: number | null;
};

type Row = Record<string, unknown>;
const record = (value: unknown): Row | null => value && typeof value === "object" && !Array.isArray(value) ? value as Row : null;
const count = (value: unknown): number | null => typeof value === "number" && Number.isSafeInteger(value) && value >= 0
  ? value : typeof value === "string" && /^\d+$/.test(value) ? Number(value) : null;

export function normalizeTikTokProfileVideo(value: unknown, author: string): TikTokProfileVideo | null {
  const row = record(value);
  if (!row) return null;
  const id = String(row.aweme_id ?? row.id ?? "");
  if (!/^\d{10,25}$/.test(id)) return null;
  const rawDate = row.create_time_utc ?? row.createTimeISO ?? row.create_time;
  const timestamp = typeof rawDate === "number" ? rawDate * 1000 : Date.parse(String(rawDate ?? ""));
  if (!Number.isFinite(timestamp)) return null;
  const description = String(row.desc ?? row.description ?? "").slice(0, 2200);
  const stats = record(row.statistics) ?? row;
  const hashtags = Array.from(new Set(Array.from(description.matchAll(/#([\p{L}\p{M}\p{N}_]+)/gu),
    (match) => match[1].toLowerCase()))).slice(0, 30);
  return {
    externalId: id, url: `https://www.tiktok.com/@${author}/video/${id}`, author,
    title: description.split(/\r?\n/, 1)[0].slice(0, 120) || "Видео TikTok", description,
    hashtags, publishedAt: new Date(timestamp).toISOString(),
    views: count(stats.play_count ?? row.play_count),
    likes: count(stats.digg_count ?? row.digg_count),
    comments: count(stats.comment_count ?? row.comment_count),
  };
}

export function parseTikTokProfilePage(value: unknown, author: string) {
  const page = record(value);
  if (!page || page.success === false || !Array.isArray(page.aweme_list)) throw new Error("Неожиданный ответ TikTok API.");
  const videos = page.aweme_list.flatMap((row) => {
    const video = normalizeTikTokProfileVideo(row, author);
    return video ? [video] : [];
  });
  const cursor = String(page.max_cursor ?? "");
  return { videos, hasMore: page.has_more === true || page.has_more === 1,
    cursor: /^\d{1,20}$/.test(cursor) ? cursor : null };
}
