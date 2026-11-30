import { workspace } from "@/lib/workspace";
import { coverBucket } from "@/lib/video-covers";

export async function GET(_request: Request, { params }: { params: Promise<{id:string}> }) {
  const { id } = await params;
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id)) return new Response(null, {status:404});
  const session = await workspace();
  if (session.mode !== "team") return new Response(null, {status:401, headers: {"Cache-Control":"private, no-store"}});
  const { data, error } = await session.supabase.storage.from(coverBucket).download(`${id}.jpg`);
  if (error || !data) return new Response(null, {status:404, headers: {"Cache-Control":"private, no-store"}});
  return new Response(data, { headers: {"Content-Type":"image/jpeg", "Cache-Control":"private, max-age=60",
    "X-Content-Type-Options":"nosniff", "Vary":"Cookie"} });
}
