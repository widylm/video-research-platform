"use server";

import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { parseTikTokProfilePage } from "@/lib/tiktok-profile";
import { workspace } from "@/lib/workspace";

const request = z.object({ author: z.string().trim().toLowerCase().regex(/^[a-z0-9_.]{1,30}$/),
  days: z.union([z.literal(7), z.literal(10), z.literal(30), z.literal(90)]), force: z.boolean().default(false) });
const tokenData = z.object({ author: request.shape.author, days: request.shape.days,
  userId: z.uuid(), cursor: z.string().regex(/^\d{1,20}$/).nullable(), pages: z.number().int().min(0).max(10),
  collected: z.number().int().min(0), saved: z.number().int().min(0), expires: z.number().int() });
type TokenData = z.infer<typeof tokenData>;

export type TikTokAuthorProgress = { state: "running"; token: string; collected: number; saved: number; pages: number }
  | { state: "complete"; cached: boolean; collected: number; saved: number; pages: number; truncated: boolean };
type Result = { data: TikTokAuthorProgress } | { error: string };

function secret() {
  const value = process.env.KADR_APIFY_SUPABASE_SECRET_KEY?.trim();
  if (!value) throw new Error("Сбор TikTok не настроен.");
  return value;
}
function sign(payload: string) {
  return createHmac("sha256", secret()).update("tiktok-author-v1\0").update(payload).digest();
}
function encode(data: TokenData) {
  const payload = Buffer.from(JSON.stringify(data)).toString("base64url");
  return `${payload}.${sign(payload).toString("base64url")}`;
}
function decode(token: string): TokenData {
  if (token.length > 1200 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(token)) throw new Error("Задание повреждено.");
  const [payload, signature] = token.split(".");
  if (!timingSafeEqual(Buffer.from(signature,"base64url"),sign(payload))) throw new Error("Задание повреждено.");
  const data = tokenData.parse(JSON.parse(Buffer.from(payload,"base64url").toString("utf8")));
  if (data.expires < Date.now()) throw new Error("Время задания истекло. Начните сбор заново.");
  return data;
}
async function editor() {
  const session = await workspace();
  if (session.mode !== "team" || session.profile.role === "viewer") throw new Error("Сбор доступен участникам команды.");
  return session;
}

export async function startTikTokAuthorCollection(input: unknown): Promise<Result> {
  const parsed = request.safeParse(input);
  if (!parsed.success) return { error: "Выберите автора и период." };
  try {
    const session = await editor();
    if (!process.env.SCRAPECREATORS_API_KEY) throw new Error("TikTok API не подключён.");
    const { data: author, error } = await session.supabase.from("catalog_authors")
      .select("last_profile_collected_at,last_profile_period_days")
      .eq("platform","tiktok").eq("username",parsed.data.author).maybeSingle();
    if (error || !author) throw new Error("Автор не найден в каталоге.");
    if (!parsed.data.force && author.last_profile_collected_at
      && Date.now() - Date.parse(author.last_profile_collected_at) < 86_400_000
      && (author.last_profile_period_days ?? 0) >= parsed.data.days) {
      return { data: { state: "complete", cached: true, collected: 0, saved: 0, pages: 0, truncated: false } };
    }
    return { data: { state: "running", token: encode({ author: parsed.data.author, days: parsed.data.days,
      userId: session.profile.id, cursor: null, pages: 0, collected: 0, saved: 0, expires: Date.now()+1_800_000 }),
      collected: 0, saved: 0, pages: 0 } };
  } catch (error) { return { error: error instanceof Error ? error.message : "Не удалось начать сбор TikTok." }; }
}

export async function pollTikTokAuthorCollection(input: unknown): Promise<Result> {
  if (typeof input !== "string") return { error: "Задание повреждено." };
  try {
    const session = await editor();
    const current = decode(input);
    if (current.userId !== session.profile.id) throw new Error("Задание принадлежит другому пользователю.");
    const apiKey = process.env.SCRAPECREATORS_API_KEY?.trim();
    if (!apiKey) throw new Error("TikTok API не подключён.");
    const url = new URL("https://api.scrapecreators.com/v3/tiktok/profile/videos");
    url.searchParams.set("handle",current.author);
    url.searchParams.set("sort_by","latest");
    url.searchParams.set("include_pinned","false");
    url.searchParams.set("trim","true");
    if (current.cursor) url.searchParams.set("max_cursor",current.cursor);
    const response = await fetch(url,{headers:{"x-api-key":apiKey},cache:"no-store",signal:AbortSignal.timeout(45_000)});
    if (!response.ok) throw new Error(`TikTok API вернул ошибку ${response.status}.`);
    const page = parseTikTokProfilePage(await response.json(),current.author);
    const cutoff = Date.now()-current.days*86_400_000;
    const fresh = page.videos.filter((video)=>Date.parse(video.publishedAt)>=cutoff);
    const seenOld = page.videos.some((video)=>Date.parse(video.publishedAt)<cutoff);
    let saved = current.saved;
    for (let offset=0;offset<fresh.length;offset+=8) {
      const results = await Promise.all(fresh.slice(offset,offset+8).map((video)=>session.supabase.rpc("save_author_profile_video",{
        p_platform:"tiktok",p_external_id:video.externalId,p_url:video.url,p_author:video.author,
        p_title:video.title,p_description:video.description,p_hashtags:video.hashtags,p_published_at:video.publishedAt,
        p_views:video.views,p_plays:video.views,p_likes:video.likes,p_comments:video.comments,
      })));
      if (results.some((result)=>result.error)) throw new Error("Не все ролики сохранены. Повторите проверку задания.");
      saved+=results.length;
    }
    const collected = current.collected+fresh.length;
    const pages = current.pages+1;
    const truncated = page.hasMore && !seenOld && (pages>=10 || !page.cursor || page.cursor===current.cursor);
    if (page.hasMore && page.cursor && page.cursor!==current.cursor && !seenOld && !truncated) {
      return { data: { state:"running", token:encode({...current,cursor:page.cursor,pages,collected,saved}),
        pages,collected,saved } };
    }
    if (!truncated) {
      const {error} = await session.supabase.rpc("mark_author_profile_collected",{
        p_platform:"tiktok",p_username:current.author,p_days:current.days,
      });
      if (error) throw new Error("Ролики сохранены, но дата последнего сбора не обновилась.");
    }
    return { data: { state:"complete",cached:false,collected,saved,pages,truncated } };
  } catch (error) { return { error: error instanceof Error ? error.message : "Не удалось собрать видео TikTok." }; }
}
