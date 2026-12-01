import { Buffer } from "node:buffer";
import { createHmac, timingSafeEqual } from "node:crypto";
import { createServerClient, parseCookieHeader, serializeCookieHeader } from "@supabase/ssr";
import { ApifyHttpError, apifyMaxAmount, apifyPageSize, candidateLimit, coregentOptInHeader, createApifyClient, estimateInstagramCost, estimateTikTokCost, instagramStatusRows, parseBulkSearchQuery, scrapeExpandedWeekHeader, searchAmounts, usesScrapeCreators, type ApifyJob, type BulkSearchQuery } from "./apify.ts";
import { createApifySearchStore, forwardSearchResult, readApifySearch, readApifySettings, type RunningSearch } from "./apify-search-store.ts";
import { missingScrapeCreators, scrapeCreatorsPage, scrapeCreatorsRunPrefix, ScrapeCreatorsError } from "./scrapecreators.ts";
import { supabaseConfig } from "./supabase-config.ts";

type Profile = { id: string; role: "admin" | "member" | "viewer" };

function parseMonthlyLimit(value: unknown) {
  if (!value || typeof value !== "object" || Object.keys(value).length !== 1 || !("monthlyLimit" in value)) return null;
  const { monthlyLimit } = value;
  return typeof monthlyLimit === "number" && Number.isInteger(monthlyLimit)
    && monthlyLimit >= 0 && monthlyLimit <= 2_147_483_647 ? monthlyLimit : null;
}

const quotes = {
  tiktok: Object.fromEntries(searchAmounts.map((amount) => [amount, estimateTikTokCost(amount)])),
  instagram: Object.fromEntries(searchAmounts.map((amount) => [amount, estimateInstagramCost(amount)])),
};
export const startUnconfirmed = "Apify не подтвердил запуск. Обратитесь к администратору.";
export const temporaryError = "Не удалось проверить поиск. Попробуем снова через несколько секунд.";

export function response(value: unknown, status = 200) {
  return Response.json(value, { status, headers: { "Cache-Control": "private, no-store" } });
}

export function requestError(error: string, status: number) {
  return response({ error }, status);
}

export function validSearchOrigin(request: Request) {
  const origin = request.headers.get("Origin");
  const fetchSite = request.headers.get("Sec-Fetch-Site");
  // OpenNext can rewrite the URL behind a proxy. Browser Fetch Metadata preserves the same-origin check.
  return (!fetchSite || fetchSite === "same-origin" || fetchSite === "none")
    && (!origin || fetchSite === "same-origin" || origin === new URL(request.url).origin);
}

async function readProfile(config: { url: string; key: string }, token: string) {
  const result = await fetch(new URL("/rest/v1/profiles?select=id,role&limit=1", config.url), {
    headers: { apikey: config.key, Authorization: `Bearer ${token}` },
    redirect: "manual",
    cache: "no-store",
    signal: AbortSignal.timeout(6_000),
  });
  if (result.status === 401 || result.status === 403) {
    await result.body?.cancel();
    return null;
  }
  if (!result.ok) {
    await result.body?.cancel();
    throw new Error("Could not read search profile.");
  }
  return (await result.json() as Profile[])[0] ?? null;
}

export async function jsonInput(request: Request, maxBytes = 2048) {
  if (request.headers.get("Content-Type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") return null;
  const reader = request.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  try {
    let text = "";
    let bytes = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel();
        return null;
      }
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode()) as unknown;
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

async function startSearch(input: BulkSearchQuery, apifyToken: string | undefined, provider: "apify" | "scrapeCreators" | "coregent" | "expandedWeek", store: ReturnType<typeof createApifySearchStore>) {
  const { platform, keyword, period, limit, thresholds } = input;
  const instagram = platform === "instagram";
  const candidates = instagram ? limit + instagramStatusRows : candidateLimit(limit);
  const fields = {
    p_platform: platform,
    p_keyword: keyword,
    p_period: period,
    p_limit: limit,
    p_thresholds: thresholds,
  };
  const reservation = provider === "expandedWeek" ? await store.reserveExpandedWeek(fields)
    : provider === "coregent" ? await store.reserveCoregent(fields)
    : provider === "scrapeCreators" ? await store.reserveScrapeCreators(fields) : await store.reserve({
      ...fields, p_candidate_limit: candidates, p_estimated_cost_usd: instagram ? estimateInstagramCost(limit) : estimateTikTokCost(limit),
    });
  if (reservation.reason === "active") return response({ ...reservation, error: "У вас уже идёт поиск." }, 409);
  if (reservation.reason === "daily") return response({ ...reservation, error: "Вы использовали все 20 запусков на сегодня." }, 429);
  if (reservation.reason === "monthly") return response({
    ...reservation,
    error: reservation.monthlyLimit === 0 ? "Администратор ещё не задал месячный лимит поиска."
      : "Общий месячный лимит запусков исчерпан.",
  }, 429);
  if (!reservation.job) throw new Error("Missing search reservation.");
  if (provider !== "apify") return response({ ...reservation, runId: reservation.job.id }, 202);

  const apify = createApifyClient(apifyToken!);
  const { id } = reservation.job;
  let runId: string;
  try {
    runId = (await apify.start(keyword, instagram ? limit : candidates, instagram ? { period, createdAt: reservation.job.createdAt, thresholds } : undefined)).id;
  } catch (error) {
    const rejected = error instanceof ApifyHttpError && [400, 401, 402, 403, 404, 422, 429].includes(error.status);
    const message = rejected
      ? error.status === 402 || error.status === 429 ? "Apify отклонил запуск из-за ограничений аккаунта или тарифа."
        : "Apify отклонил запуск. Обратитесь к администратору."
      : startUnconfirmed;
    const state = await store.attach(id, null, message, rejected);
    return response({ ...state, runId: null, ...(rejected ? { error: message } : {}) }, rejected ? 502 : 202);
  }

  const state = await store.attach(id, runId, null).catch(() => store.attach(id, runId, null));
  return response({ ...state, runId }, 202);
}

const jobPath = /^\/api\/video-search\/([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/(status|save)\/?$/i;
const failedRuns: Record<string, string> = {
  FAILED: "Apify не смог собрать видео. Попробуйте запустить поиск ещё раз.",
  "TIMED-OUT": "Apify не успел собрать видео за отведённое время. Попробуйте запустить поиск ещё раз.",
  ABORTED: "Сбор видео в Apify был остановлен.",
};

const cursorHeader = "X-Kadr-Apify-Cursor";
type ImportCursor = { platform?: ApifyJob["platform"]; id: string; ownerId: string; runId: string; datasetId: string; candidateLimit: number; offset: number; expires: number };

function cursorMac(payload: string, session: string, secret: string) {
  return createHmac("sha256", secret).update("kadr-apify-cursor-v1\0").update(session).update("\0").update(payload).digest();
}

function readCursor(encoded: string | null, id: string, session: string, secret: string): ImportCursor | null {
  if (!encoded || encoded.length > 800 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(encoded)) return null;
  const [payload, signature] = encoded.split(".");
  if (!timingSafeEqual(Buffer.from(signature, "base64url"), cursorMac(payload, session, secret))) return null;
  const cursor = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as ImportCursor;
  return cursor.id === id && cursor.expires > Date.now() ? cursor : null;
}

function progress(job: ApifyJob, cursor: ImportCursor, session: string, secret: string) {
  const result = response({ job });
  if (job.status === "importing") {
    const payload = Buffer.from(JSON.stringify({ ...cursor, offset: job.processedCount })).toString("base64url");
    result.headers.set(cursorHeader, `${payload}.${cursorMac(payload, session, secret).toString("base64url")}`);
  }
  return result;
}

async function pollScrapeCreators(current: RunningSearch, store: ReturnType<typeof createApifySearchStore>, key: string | undefined) {
  const { job } = current;
  const claim = await store.claimScrapeCreatorsPage(job.id);
  if (!("page" in claim)) return response(claim);

  let page;
  let error: "missing" | "account" | "request" | null = null;
  try {
    if (key) page = await scrapeCreatorsPage(key, job, claim.cursor, claim.windowDays);
    else error = "missing";
  } catch (cause) {
    error = cause instanceof ScrapeCreatorsError && [401, 402, 403, 429].includes(cause.status)
      ? "account" : "request";
  }
  return forwardSearchResult(await store.acceptScrapeCreatorsPage(job.id, claim.page, error, page, claim.windowDays));
}

async function pollCoregent(job: ApifyJob, store: ReturnType<typeof createApifySearchStore>, token: string | undefined) {
  const claim = await store.claimCoregent(job.id);
  if (!("action" in claim)) return response(claim);
  if (!token) {
    return forwardSearchResult(await store.recordCoregent(job.id, {
      ...(claim.action === "poll" ? { p_run_id: claim.runId } : {}),
      ...(claim.action === "import" ? { p_dataset_id: claim.datasetId } : {}),
      p_error: "Добор через Coregent недоступен. Проверьте подключение Apify.",
    }));
  }
  const apify = createApifyClient(token);
  if (claim.action === "start") {
    let started;
    try {
      started = await apify.startCoregent(job, claim.thresholds);
    } catch (error) {
      const message = error instanceof ApifyHttpError && [402, 429].includes(error.status)
        ? "Apify отклонил добор через Coregent. Проверьте баланс и лимиты."
        : "Apify не подтвердил запуск Coregent.";
      return forwardSearchResult(await store.recordCoregent(job.id, { p_error: message }));
    }
    const attach = () => store.recordCoregent(job.id, { p_run_id: started.id });
    return forwardSearchResult(await attach().catch(attach));
  }
  if (claim.action === "poll") {
    const run = await apify.status(claim.runId);
    const fields = { p_run_id: claim.runId };
    if (run.status === "SUCCEEDED" && run.datasetId) {
      return forwardSearchResult(await store.recordCoregent(job.id, { ...fields, p_dataset_id: run.datasetId }));
    }
    if (run.status === "SUCCEEDED" || failedRuns[run.status]) {
      return forwardSearchResult(await store.recordCoregent(job.id, { ...fields, p_error: "Coregent не смог завершить добор." }));
    }
    return response({ job });
  }
  const limit = Math.min(apifyPageSize, job.limit + instagramStatusRows - claim.offset);
  let page;
  try {
    page = await apify.items(claim.datasetId, claim.offset, limit, "instagram", true);
  } catch (error) {
    if (!(error instanceof ApifyHttpError) || ![401, 403, 404].includes(error.status)) throw error;
    return forwardSearchResult(await store.recordCoregent(job.id, {
      p_dataset_id: claim.datasetId, p_error: "Результаты добора через Coregent недоступны.",
    }));
  }
  return forwardSearchResult(await store.importPage(page.body, true, {
    p_id: job.id, p_dataset_id: claim.datasetId, p_offset: claim.offset, p_page_size: limit, p_total: page.total,
  }, true));
}

async function pollStatus(
  id: string, config: { url: string; key: string }, sessionToken: string,
  apifyToken: string | undefined, scrapeCreatorsKey: string | undefined, secretKey: string | undefined, encodedCursor: string | null,
) {
  const checkpoint = secretKey ? readCursor(encodedCursor, id, sessionToken, secretKey) : null;
  let current: RunningSearch | null = null;
  if (!checkpoint) {
    const result = await readApifySearch(config.url, config.key, sessionToken, id);
    if (!result.ok) {
      await result.body?.cancel();
      if (result.status === 404) return requestError("Поиск не найден.", 404);
      if (result.status === 401) return requestError("Войдите в рабочее пространство.", 401);
      return requestError(temporaryError, 503);
    }
    if (result.status !== 202) return forwardSearchResult(result);
    current = await result.json() as RunningSearch;
  }
  if (current?.runId?.startsWith(scrapeCreatorsRunPrefix)) {
    if (!secretKey) return requestError(missingScrapeCreators, 503);
    const store = createApifySearchStore(config.url, secretKey, current.ownerId);
    return current.job.coregent ? pollCoregent(current.job, store, apifyToken) : pollScrapeCreators(current, store, scrapeCreatorsKey);
  }
  if (!apifyToken || !secretKey) return requestError("Серверу недоступен Apify. Обратитесь к администратору.", 503);

  const apify = createApifyClient(apifyToken);
  const state = checkpoint ?? current!;
  const platform = checkpoint?.platform ?? current?.job.platform ?? "tiktok";
  const store = createApifySearchStore(config.url, secretKey, state.ownerId);
  const runFields = { p_id: id, p_run_id: state.runId };

  if (state.datasetId) {
    const cursor = checkpoint ?? {
      id, platform, ownerId: state.ownerId, runId: state.runId, datasetId: state.datasetId,
      candidateLimit: state.candidateLimit, offset: state.offset, expires: Date.now() + 900_000,
    };
    const limit = Math.min(apifyPageSize, cursor.candidateLimit - cursor.offset);
    const page = await apify.items(cursor.datasetId, cursor.offset, limit, platform);
    // The authenticated database write locks the job and compares its saved offset.
    // Replaying a checkpoint returns current progress without writing the page twice.
    const result = await store.importPage(page.body, platform === "instagram", {
      ...runFields, p_offset: cursor.offset, p_page_size: limit, p_total: page.total,
    });
    const { job } = await result.json() as { job: ApifyJob };
    return progress(job, cursor, sessionToken, secretKey);
  }

  const run = await apify.status(state.runId);
  if (failedRuns[run.status]) {
    return forwardSearchResult(await store.finish({ ...runFields, p_error: failedRuns[run.status] }));
  }
  if (run.status !== "SUCCEEDED") return response({ job: current!.job });
  if (!run.datasetId) throw new Error("Missing Apify dataset ID.");
  const result = await store.beginImport({ ...runFields, p_dataset_id: run.datasetId });
  const { job } = await result.json() as { job: ApifyJob };
  return progress(job, {
    id, platform, ownerId: state.ownerId, runId: state.runId, datasetId: run.datasetId,
    candidateLimit: state.candidateLimit, offset: job.processedCount, expires: Date.now() + 900_000,
  }, sessionToken, secretKey);
}

async function readSessionToken(request: Request, config: { url: string; key: string }, sessionHeaders: Headers) {
  const incoming = parseCookieHeader(request.headers.get("Cookie") ?? "")
    .flatMap(({ name, value }) => value === undefined ? [] : [{ name, value }]);
  const cookieName = `sb-${new URL(config.url).hostname.split(".")[0]}-auth-token`;
  const direct = incoming.find(({ name }) => name === cookieName)?.value;
  let encoded = direct ?? "";
  if (!direct) {
    for (let part = 0; part < incoming.length; part++) {
      const chunk = incoming.find(({ name }) => name === `${cookieName}.${part}`)?.value;
      if (!chunk) break;
      encoded += chunk;
    }
  }
  if (!encoded) return null;
  try {
    // @supabase/ssr stores the session JSON in a base64url cookie, with chunking when needed.
    const content = encoded.startsWith("base64-") ? Buffer.from(encoded.slice(7), "base64url").toString("utf8") : encoded;
    const session = JSON.parse(content) as { access_token?: string; expires_at?: number } | null;
    if (typeof session?.access_token === "string" && typeof session.expires_at === "number"
        && session.expires_at > Date.now() / 1000 + 60) return session.access_token;
  } catch {
    return null;
  }

  // Delegate rotation and cookie serialization to the same SDK that issued the session.
  const supabase = createServerClient(config.url, config.key, {
    cookieOptions: { httpOnly: true, secure: new URL(request.url).protocol === "https:" },
    cookies: {
      getAll: () => incoming,
      setAll(values, headers) {
        for (const { name, value, options } of values) {
          sessionHeaders.append("Set-Cookie", serializeCookieHeader(name, value, options));
        }
        for (const [name, value] of Object.entries(headers ?? {})) sessionHeaders.set(name, value);
      },
    },
  });
  return (await supabase.auth.getSession()).data.session?.access_token ?? null;
}

export async function handleApifySearch(request: Request, env = process.env, pathname?: string) {
  const path = pathname ?? new URL(request.url).pathname;
  const match = jobPath.exec(path);
  const id = match?.[1];
  const isStatus = match?.[2] === "status";
  const isSave = match?.[2] === "save";
  if (!id && path !== "/api/video-search" && path !== "/api/video-search/") return requestError("Поиск не найден.", 404);
  if (!(id ? request.method === "POST" : ["GET", "POST", "PATCH"].includes(request.method))) {
    return new Response(null, { status: 405, headers: { Allow: id ? "POST" : "GET, POST, PATCH" } });
  }
  if (!validSearchOrigin(request)) return requestError("Запрос пришёл с другого сайта.", 403);

  const sessionHeaders = new Headers();
  async function handle() {
    const config = supabaseConfig(env);
    if (!config) return requestError("Войдите в рабочее пространство.", 401);
    // The cookie supplies only the bearer credential. Supabase verifies it before authorization.
    const sessionToken = await readSessionToken(request, config, sessionHeaders);
    if (!sessionToken) return requestError("Войдите в рабочее пространство.", 401);
    const apifyToken = env.APIFY_TOKEN?.trim();
    const scrapeCreatorsKey = env.SCRAPECREATORS_API_KEY?.trim();
    const secretKey = env.KADR_APIFY_SUPABASE_SECRET_KEY?.trim();
    if (id && isStatus) return pollStatus(id, config, sessionToken, apifyToken, scrapeCreatorsKey, secretKey, request.headers.get(cursorHeader));

    if (request.method === "GET" || request.method === "PATCH") {
      const limit = request.method === "PATCH" ? parseMonthlyLimit(await jsonInput(request)) : null;
      if (request.method === "PATCH" && limit === null) {
        return requestError("Введите целое неотрицательное число запусков.", 400);
      }
      const settings = await readApifySettings(config.url, config.key, sessionToken, limit);
      if (settings.status === 403) {
        await settings.body?.cancel();
        return requestError(request.method === "PATCH" ? "Месячный лимит может менять только администратор."
          : "Поиск доступен администраторам и участникам.", 403);
      }
      if (settings.status === 401) {
        await settings.body?.cancel();
        return requestError("Войдите в рабочее пространство.", 401);
      }
      if (!settings.ok) {
        await settings.body?.cancel();
        throw new Error("Could not read search settings.");
      }
      return request.method === "PATCH" ? forwardSearchResult(settings)
        : response({ ...await settings.json(), quotes, maxAmount: apifyMaxAmount,
          available: Boolean(secretKey && (apifyToken || scrapeCreatorsKey)),
          providers: { apify: Boolean(secretKey && apifyToken), scrapeCreators: Boolean(secretKey && scrapeCreatorsKey) } });
    }

    const profile = await readProfile(config, sessionToken);
    if (!profile) return requestError("Войдите в рабочее пространство.", 401);
    if (profile.role === "viewer") return requestError("Поиск доступен администраторам и участникам.", 403);
    if (!secretKey) return requestError("Массовый поиск пока не подключён.", 503);
    const store = createApifySearchStore(config.url, secretKey, profile.id);
    if (id && isSave) {
      const body = await jsonInput(request, 36_000);
      const externalIds = body && typeof body === "object" && "externalIds" in body ? body.externalIds : null;
      if (!Array.isArray(externalIds) || externalIds.length < 1 || externalIds.length > apifyMaxAmount
        || externalIds.some((value) => typeof value !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(value))) {
        return requestError("Отметьте видео для сохранения.", 400);
      }
      const saved = await store.saveReview(id, externalIds);
      if (saved.status === 404) {
        await saved.body?.cancel();
        return requestError("Результаты этого поиска недоступны.", 404);
      }
      return forwardSearchResult(saved);
    }
    const input = parseBulkSearchQuery(await jsonInput(request));
    if (!input) return requestError("Проверьте запрос, период и количество видео.", 400);
    const scrapeCreators = Boolean(scrapeCreatorsKey && usesScrapeCreators(input.platform, input.keyword));
    const coregent = request.headers.get(coregentOptInHeader) === "1";
    const expandedWeek = request.headers.get(scrapeExpandedWeekHeader) === "1";
    if (expandedWeek && (!scrapeCreators || coregent || input.platform !== "instagram" || input.period !== "7d" || input.limit !== 100)) {
      return requestError("Расширение периода доступно для поиска 100 Reels по хештегу за неделю.", 400);
    }
    if (coregent && !(scrapeCreators && apifyToken && input.platform === "instagram")) {
      return requestError("Добор через Coregent доступен для поиска Instagram по хештегу с подключёнными ScrapeCreators и Apify.", 400);
    }
    if (!apifyToken && !scrapeCreators) return requestError("Поиск для этого запроса пока не подключён.", 503);
    return startSearch(input, apifyToken, expandedWeek ? "expandedWeek" : coregent ? "coregent" : scrapeCreators ? "scrapeCreators" : "apify", store);
  }

  let result: Response;
  try {
    result = await handle();
  } catch {
    const error = isStatus ? temporaryError : isSave ? "Не удалось сохранить выбранные видео. Попробуйте ещё раз." : request.method === "GET" ? "Не удалось загрузить лимиты поиска. Попробуйте ещё раз."
      : request.method === "PATCH" ? "Не удалось сохранить месячный лимит. Попробуйте ещё раз."
        : "Не удалось подтвердить запуск. Проверьте статус поиска.";
    result = requestError(error, 503);
  }
  sessionHeaders.forEach((value, name) => {
    if (name !== "set-cookie") result.headers.set(name, value);
  });
  for (const cookie of sessionHeaders.getSetCookie()) result.headers.append("Set-Cookie", cookie);
  return result;
}
