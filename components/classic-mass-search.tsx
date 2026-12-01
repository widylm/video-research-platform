"use client";

import { Search } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { searchAmounts, searchPeriodLabels, searchPeriodValues, type ApifyJob, type SearchAmount, type SearchPeriod } from "@/lib/apify";
import type { Platform, Video } from "@/lib/videos";
import { InlineVideo } from "./inline-video";
import { PlatformBadge, VideoMetrics } from "./video-results";

type SearchState = { dailyRemaining: number; monthlyLimit: number; job: ApifyJob | null;
  available?: boolean; providers?: { apify: boolean; scrapeCreators: boolean } };
type Status = { job: ApifyJob; videos?: Video[]; error?: string };

export function ClassicMassSearch({ onSaved }: { onSaved: () => void }) {
  const [settings, setSettings] = useState<SearchState | null>(null);
  const [platform, setPlatform] = useState<Platform>("tiktok");
  const [keyword, setKeyword] = useState("");
  const [period, setPeriod] = useState<SearchPeriod>("7d");
  const [limit, setLimit] = useState<SearchAmount>(100);
  const [job, setJob] = useState<ApifyJob | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [videos, setVideos] = useState<Video[]>([]);
  const [error, setError] = useState("");
  const [starting, setStarting] = useState(false);
  const savedRef = useRef(onSaved);
  savedRef.current = onSaved;

  useEffect(() => {
    let active = true;
    void fetch("/api/video-search", { cache: "no-store" }).then(async (response) => {
      const state = await response.json() as SearchState & { error?: string };
      if (!active) return;
      if (!response.ok) { setError(state.error ?? "Не удалось загрузить параметры поиска."); return; }
      setSettings(state);
      setJob(state.job);
      if (state.job && ["starting", "running", "importing", "succeeded"].includes(state.job.status)) setJobId(state.job.id);
    }).catch(() => { if (active) setError("Не удалось загрузить параметры поиска."); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!jobId) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    let cursor: string | null = null;
    async function poll() {
      try {
        const response = await fetch(`/api/video-search/${jobId}/status`, {
          method: "POST", cache: "no-store", headers: cursor ? { "X-Kadr-Apify-Cursor": cursor } : {},
        });
        cursor = response.headers.get("X-Kadr-Apify-Cursor");
        const status = await response.json() as Status;
        if (cancelled) return;
        if (!response.ok) {
          setError(status.error ?? "Не удалось проверить поиск.");
          timer = setTimeout(poll, 5_000);
          return;
        }
        setError(""); setJob(status.job);
        if (status.videos) setVideos(status.videos);
        if (status.job.status === "succeeded" && status.videos) { setJobId(null); savedRef.current(); return; }
        if (status.job.status === "failed") { setJobId(null); return; }
        timer = setTimeout(poll, status.job.status === "importing" ? 1_000 : 5_000);
      } catch {
        if (!cancelled) { setError("Связь прервалась. Продолжим проверку через несколько секунд."); timer = setTimeout(poll, 5_000); }
      }
    }
    timer = setTimeout(poll, 0);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [jobId]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!keyword.trim() || starting || jobId) return;
    setStarting(true); setError(""); setVideos([]);
    try {
      const response = await fetch("/api/video-search", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ platform, keyword: keyword.trim(), period, limit, thresholds: {} }),
      });
      const state = await response.json() as SearchState & { error?: string };
      if (!response.ok) { setError(state.error ?? "Не удалось запустить поиск."); return; }
      setSettings(state); setJob(state.job); setJobId(state.job?.id ?? null);
    } catch { setError("Не удалось подтвердить запуск. Проверьте незавершённое задание перед повтором."); }
    finally { setStarting(false); }
  }

  const busy = starting || !!jobId;
  return <>
    <form className="panel pilot-form" onSubmit={submit}>
      <div className="pilot-fields">
        <label>Слово или хэштег<input type="search" value={keyword} onChange={(event) => setKeyword(event.target.value)}
          maxLength={200} required placeholder="Например, кофе или #aishortfilm" disabled={busy}/></label>
        <label>Платформа<select value={platform} disabled={busy} onChange={(event) => setPlatform(event.target.value as Platform)}>
          <option value="tiktok">TikTok</option><option value="instagram">Instagram Reels</option>
        </select></label>
        <label>Период<select value={period} disabled={busy} onChange={(event) => setPeriod(event.target.value as SearchPeriod)}>
          {searchPeriodValues.map((value) => <option value={value} key={value}>{searchPeriodLabels[value]}</option>)}
        </select></label>
        <label>Количество видео<select value={limit} disabled={busy} onChange={(event) => setLimit(Number(event.target.value) as SearchAmount)}>
          {searchAmounts.map((value) => <option value={value} key={value}>{value}</option>)}
        </select></label>
      </div>
      <div className="pilot-actions">
        <span>Поиск {platform === "instagram" ? "Instagram через Apify" : "TikTok через ScrapeCreators"}. Результаты сохраняются в каталог видео, авторы добавляются автоматически.</span>
        <button className="button primary" type="submit" disabled={busy || !settings?.available}><Search size={17}/> {busy ? "Ищем…" : "Найти видео"}</button>
      </div>
      {settings && <p className="field-hint">Осталось запусков сегодня: {settings.dailyRemaining} из 20.</p>}
    </form>
    {job && <p className="notice" role="status">{job.status === "succeeded"
      ? `Найдено ${job.foundCount ?? videos.length} роликов. Они сохранены в каталоге.`
      : job.status === "failed" ? job.error ?? "Сбор завершился с ошибкой."
        : `Проверено: ${job.processedCount}. Найдено: ${job.foundCount ?? 0}.`}</p>}
    {error && <p className="notice error" role="alert">{error}</p>}
    {videos.length > 0 && <section className="results-section" aria-label="Результаты массового поиска">
      <h2>Найденные ролики · {videos.length}</h2>
      <div className="video-grid">{videos.map((video) => <article className="panel pilot-card" key={`${video.platform}:${video.externalId}`}>
        <PlatformBadge platform={video.platform}/>
        <h3>{video.title || "Видео"}</h3>
        {video.author && <p className="video-author">@{video.author}</p>}
        <InlineVideo video={video}/>
        {video.description && <p>{video.description}</p>}
        <VideoMetrics video={video}/>
        {video.url && <a href={video.url} target="_blank" rel="noreferrer">Открыть оригинал</a>}
      </article>)}</div>
    </section>}
  </>;
}
