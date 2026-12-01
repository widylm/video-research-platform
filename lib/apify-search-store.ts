import type { ApifyJob, SearchState, SearchStatus, SearchThresholds } from "./apify.ts";

export type RunningSearch = {
  job: ApifyJob;
  ownerId: string;
  runId: string;
  candidateLimit: number;
  datasetId: string | null;
  offset: number;
};

type Reservation = SearchState & { reason?: "active" | "daily" | "monthly" };
type ScrapeCreatorsClaim = { page: number; cursor: string | null; windowDays?: ApifyJob["scrapeWindowDays"] } | SearchStatus;
type CoregentClaim = SearchStatus | { action: "start"; thresholds: SearchThresholds }
  | { action: "poll"; runId: string } | { action: "import"; datasetId: string; offset: number };

function postRpc(url: string, key: string, fn: string, fields: Record<string, unknown>, token?: string) {
  return fetch(new URL(`/rest/v1/rpc/${fn}`, url), {
    method: "POST",
    headers: {
      apikey: key,
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      "Content-Type": "application/json",
    },
    redirect: "manual",
    cache: "no-store",
    signal: AbortSignal.timeout(6_000),
    body: JSON.stringify(fields),
  });
}

export function readApifySearch(url: string, key: string, token: string, id: string) {
  return postRpc(url, key, "apify_search_status", { p_id: id }, token);
}

export function readApifySettings(url: string, key: string, token: string, monthlyLimit: number | null) {
  return postRpc(url, key, "apify_editor_settings", { p_new_limit: monthlyLimit }, token);
}

export function createApifySearchStore(url: string, key: string, userId: string) {
  async function rpc(fn: string, fields: Record<string, unknown>) {
    const response = await postRpc(url, key, fn, { p_user_id: userId, ...fields },
      key.startsWith("sb_secret_") ? undefined : key);
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error("Apify search database request failed.");
    }
    return response;
  }

  async function json<T>(fn: string, fields: Record<string, unknown>) {
    return (await rpc(fn, fields)).json() as Promise<T>;
  }

  return {
    reserve: (fields: Record<string, unknown>) => json<Reservation>("apify_reserve_review", fields),
    reserveScrapeCreators: (fields: Record<string, unknown>) => json<Reservation>("scrapecreators_reserve", fields),
    reserveExpandedWeek: (fields: Record<string, unknown>) => json<Reservation>("scrapecreators_reserve_expanded_week", fields),
    reserveCoregent: (fields: Record<string, unknown>) => json<Reservation>("scrapecreators_reserve_with_coregent", fields),
    claimCoregent: (id: string) => json<CoregentClaim>("instagram_coregent_claim", { p_id: id }),
    recordCoregent: (id: string, fields: Record<string, unknown>) => rpc("instagram_coregent_record", { p_id: id, ...fields }),
    claimScrapeCreatorsPage: (id: string) => json<ScrapeCreatorsClaim>("scrapecreators_claim_page", { p_id: id }),
    async acceptScrapeCreatorsPage(id: string, page: number, error: "missing" | "account" | "request" | null,
      body?: ReadableStream<Uint8Array>, windowDays?: ApifyJob["scrapeWindowDays"]) {
      // Keep the provider payload as a stream. The database parses and stages one page.
      const init: RequestInit & { duplex: "half" } = {
        method: "POST", body: body ?? "{}", duplex: "half",
        headers: {
          apikey: key,
          ...(key.startsWith("sb_secret_") ? {} : { Authorization: `Bearer ${key}` }),
          "Content-Type": "text/plain",
          "X-Kadr-ScrapeCreators-Page": JSON.stringify({ user_id: userId, id, page, error, windowDays }),
        },
        redirect: "manual",
        signal: AbortSignal.timeout(15_000),
      };
      const result = await fetch(new URL("/rest/v1/rpc/scrapecreators_accept_page", url), init);
      if (!result.ok) {
        await result.body?.cancel();
        throw new Error("ScrapeCreators page import failed.");
      }
      return result;
    },
    async saveReview(id: string, externalIds: string[]) {
      const result = await postRpc(url, key, "apify_save_review", { p_user_id: userId, p_id: id, p_external_ids: externalIds },
        key.startsWith("sb_secret_") ? undefined : key);
      if (!result.ok && result.status !== 404) {
        await result.body?.cancel();
        throw new Error("Catalog save failed.");
      }
      return result;
    },
    attach: (id: string, runId: string | null, error: string | null, rejected = false) =>
      json<SearchState>("apify_attach_run", { p_id: id, p_run_id: runId, p_error: error, p_rejected: rejected }),
    finish: (fields: Record<string, unknown>) => rpc("apify_finish_run", fields),
    beginImport: (fields: Record<string, unknown>) => rpc("apify_begin_import", fields),
    async importPage(body: ReadableStream<Uint8Array>, instagram: boolean, fields: Record<string, unknown>, coregent = false) {
      // Reels and diagnostic rows have different keys. Send raw text so PostgREST
      // leaves the mixed array intact. TikTok retains its existing JSON RPC.
      // The trusted cursor and IDs travel separately from the Apify response body.
      const init: RequestInit & { duplex: "half" } = {
        method: "POST", body, duplex: "half",
        headers: {
          apikey: key,
          ...(key.startsWith("sb_secret_") ? {} : { Authorization: `Bearer ${key}` }),
          "Content-Type": instagram ? "text/plain" : "application/json",
          "X-Kadr-Apify-Page": JSON.stringify({ p_user_id: userId, ...fields }),
        },
        redirect: "manual",
        signal: AbortSignal.timeout(6_000),
      };
      const rpc = coregent ? "instagram_coregent_import" : instagram ? "apify_import_reel_dataset" : "apify_import_dataset";
      const result = await fetch(new URL(`/rest/v1/rpc/${rpc}`, url), init);
      if (!result.ok) {
        await result.body?.cancel();
        throw new Error("Apify page import failed.");
      }
      return result;
    },
  };
}

export function forwardSearchResult(result: Response) {
  return new Response(result.body, {
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "private, no-store" },
  });
}
