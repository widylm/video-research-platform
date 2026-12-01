import type { Supabase } from "./supabase";
import type { Video } from "./videos";

export const coverByteLimit = 524_288;
export const coverBucket = "video-covers";

export function instagramCoverUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 4096) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
    if (!["cdninstagram.com", "fbcdn.net"].some((host) => url.hostname.endsWith(`.${host}`))) return null;
    return url.href;
  } catch { return null; }
}

export function isJpeg(bytes: Uint8Array) {
  return bytes.length >= 4 && bytes.length <= coverByteLimit
    && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
}

export async function fetchInstagramCover(value: unknown): Promise<Uint8Array | null> {
  const url = instagramCoverUrl(value);
  if (!url) return null;
  try {
    const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(5_000), cache: "no-store" });
    if (!response.ok || response.headers.get("content-type")?.split(";",1)[0] !== "image/jpeg"
      || Number(response.headers.get("content-length")) > coverByteLimit || !response.body) {
      await response.body?.cancel(); return null;
    }
    const reader = response.body.getReader();
    const parts: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const { done, value: part } = await reader.read();
      if (done) break;
      size += part.length;
      if (size > coverByteLimit) { await reader.cancel(); return null; }
      parts.push(part);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const part of parts) { bytes.set(part, offset); offset += part.length; }
    return isJpeg(bytes) ? bytes : null;
  } catch { return null; }
}

export async function withVideoCovers(supabase: Supabase, videos: Video[]): Promise<Video[]> {
  const ids = videos.filter((video) => !video.isMock).map((video) => video.id);
  if (!ids.length) return videos;
  const { data, error } = await supabase.rpc("saved_video_cover_versions", { video_ids: ids });
  // Older workspaces can continue to use the catalog before Storage is configured.
  if (error || !Array.isArray(data)) return videos;
  const revisions = new Map<string,string>(data.map((row) => [row.id, row.revision]));
  return videos.map((video) => revisions.has(video.id) ? { ...video,
    coverUrl: `/api/videos/${video.id}/cover?v=${encodeURIComponent(revisions.get(video.id)!)}` } : video);
}
