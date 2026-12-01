"use server";

import { z } from "zod";
import { toVideo, videoColumns, workspace, type VideoRow } from "@/lib/workspace";
import { sortVideos, type Video } from "@/lib/videos";

const platform = z.enum(["instagram", "tiktok"]);
const tag = z.string().trim().min(1).max(81).regex(/^#?[\p{L}\p{M}\p{N}_]+$/u);

export type CatalogAuthor = {
  platform: "instagram" | "tiktok";
  username: string;
  hashtags: string[];
  lastSeenAt: string;
  lastProfileCollectedAt: string | null;
  lastProfilePeriodDays: number | null;
};
type Result<T> = { data: T } | { error: string };

export async function listCatalogAuthors(): Promise<Result<CatalogAuthor[]>> {
  try {
    const session = await workspace();
    if (session.mode !== "team") return { error: "Войдите в рабочее пространство." };
    const authors: Array<{ platform: CatalogAuthor["platform"]; username: string; last_seen_at: string;
      last_profile_collected_at: string | null; last_profile_period_days: number | null }> = [];
    const tags: Array<{ platform: CatalogAuthor["platform"]; username: string; hashtag: string }> = [];
    for (let offset = 0; ; offset += 500) {
      const { data, error } = await session.supabase.from("catalog_authors")
        .select("platform, username, last_seen_at, last_profile_collected_at, last_profile_period_days")
        .order("platform").order("username").range(offset, offset + 499);
      if (error) throw error;
      authors.push(...(data ?? []) as typeof authors);
      if (!data || data.length < 500) break;
    }
    for (let offset = 0; ; offset += 500) {
      const { data, error } = await session.supabase.from("catalog_author_tags")
        .select("platform, username, hashtag")
        .order("platform").order("username").order("hashtag").range(offset, offset + 499);
      if (error) throw error;
      tags.push(...(data ?? []) as typeof tags);
      if (!data || data.length < 500) break;
    }
    const byAuthor = new Map<string, string[]>();
    for (const row of tags) {
      const key = `${row.platform}:${row.username}`;
      byAuthor.set(key, [...(byAuthor.get(key) ?? []), row.hashtag.replace(/^#+/, "")]);
    }
    return { data: authors.map((row) => ({ platform: row.platform, username: row.username,
      hashtags: Array.from(new Set(byAuthor.get(`${row.platform}:${row.username}`) ?? [])),
      lastSeenAt: row.last_seen_at, lastProfileCollectedAt: row.last_profile_collected_at,
      lastProfilePeriodDays: row.last_profile_period_days })) };
  } catch {
    return { error: "Не удалось загрузить каталог авторов." };
  }
}

export async function removeCatalogHashtag(input: unknown): Promise<Result<number>> {
  const parsed = z.object({ platform, hashtag: tag }).safeParse(input);
  if (!parsed.success) return { error: "Выберите корректный хэштег." };
  try {
    const session = await workspace();
    if (session.mode !== "team") return { error: "Войдите в рабочее пространство." };
    if (session.profile.role === "viewer") return { error: "Удалять хэштеги могут участники команды." };
    const { data, error } = await session.supabase.rpc("remove_catalog_hashtag", {
      p_platform: parsed.data.platform, p_hashtag: parsed.data.hashtag,
    });
    if (error) throw error;
    return { data: Number(data ?? 0) };
  } catch {
    return { error: "Не удалось удалить хэштег из каталога авторов." };
  }
}

export async function findCatalogAuthorVideos(input: unknown): Promise<Result<Video[]>> {
  const parsed = z.object({ platform, username: z.string().trim().min(1).max(64)
    .regex(/^@?[\p{L}\p{M}\p{N}._]+$/u), hashtag: tag.optional() }).safeParse(input);
  if (!parsed.success) return { error: "Выберите автора." };
  const username = parsed.data.username.replace(/^@/, "").toLowerCase();
  try {
    const session = await workspace();
    if (session.mode !== "team") return { error: "Войдите в рабочее пространство." };
    let query = session.supabase.from("videos").select(videoColumns)
      .eq("platform", parsed.data.platform).eq("catalog_removed", false)
      .ilike("author", username);
    if (parsed.data.hashtag) query = query.contains("hashtags", [parsed.data.hashtag.replace(/^#/, "").toLowerCase()]);
    const { data, error } = await query.order("published_at", { ascending: false, nullsFirst: false })
      .limit(1000).returns<VideoRow[]>();
    if (error) throw error;
    return { data: sortVideos((data ?? []).filter((row) => row.author.replace(/^@/, "").toLowerCase() === username)
      .map(toVideo), "recent") };
  } catch {
    return { error: "Не удалось найти видео автора в каталоге." };
  }
}

export async function countCatalogAuthorVideos(input: unknown): Promise<Result<{ total: number; matching: number }>> {
  const parsed = z.object({ platform, username: z.string().trim().min(1).max(64)
    .regex(/^@?[\p{L}\p{M}\p{N}._]+$/u), hashtag: tag.optional() }).safeParse(input);
  if (!parsed.success) return { error: "Выберите автора." };
  try {
    const session = await workspace();
    if (session.mode !== "team") return { error: "Войдите в рабочее пространство." };
    const author = parsed.data.username.replace(/^@/, "").toLowerCase();
    const base = () => session.supabase.from("videos").select("id", { count: "exact", head: true })
      .eq("platform", parsed.data.platform).eq("author", author).eq("catalog_removed", false);
    const [all, filtered] = await Promise.all([
      base(), parsed.data.hashtag ? base().contains("hashtags", [parsed.data.hashtag.replace(/^#/, "").toLowerCase()]) : Promise.resolve(null),
    ]);
    if (all.error || filtered?.error) throw all.error ?? filtered?.error;
    return { data: { total: all.count ?? 0, matching: filtered?.count ?? all.count ?? 0 } };
  } catch {
    return { error: "Не удалось подсчитать сохранённые видео автора." };
  }
}
