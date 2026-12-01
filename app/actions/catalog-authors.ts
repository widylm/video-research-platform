"use server";

import { z } from "zod";
import { workspace } from "@/lib/workspace";

const platform = z.enum(["instagram", "tiktok"]);
const tag = z.string().trim().min(1).max(81).regex(/^#?[\p{L}\p{M}\p{N}_]+$/u);

export type CatalogAuthor = {
  platform: "instagram" | "tiktok";
  username: string;
  hashtags: string[];
  lastSeenAt: string;
};
type Result<T> = { data: T } | { error: string };

export async function listCatalogAuthors(): Promise<Result<CatalogAuthor[]>> {
  try {
    const session = await workspace();
    if (session.mode !== "team") return { error: "Войдите в рабочее пространство." };
    const authors: Array<{ platform: CatalogAuthor["platform"]; username: string; last_seen_at: string }> = [];
    const tags: Array<{ platform: CatalogAuthor["platform"]; username: string; hashtag: string }> = [];
    for (let offset = 0; ; offset += 500) {
      const { data, error } = await session.supabase.from("catalog_authors")
        .select("platform, username, last_seen_at")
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
      lastSeenAt: row.last_seen_at })) };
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
