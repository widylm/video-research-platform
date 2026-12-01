import { handleApifySearch } from "@/lib/apify-search";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const GET = (request: Request) => handleApifySearch(request);
export const POST = (request: Request) => handleApifySearch(request);
export const PATCH = (request: Request) => handleApifySearch(request);
