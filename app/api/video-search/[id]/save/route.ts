import { handleApifySearch } from "@/lib/apify-search";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const POST = (request: Request) => handleApifySearch(request);
