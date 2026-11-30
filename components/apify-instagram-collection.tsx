"use client";

import { Instagram, Search } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  collectInstagramAuthorVideos, discoverInstagramCreators, listInstagramCreators, pendingInstagramCollections, pollInstagramCollection,
  type InstagramCollectionJob, type InstagramCollectionProgress, type InstagramCreator,
} from "@/app/actions/apify-instagram";
import type { Video } from "@/lib/videos";

const formatter = new Intl.NumberFormat("ru-RU");

export function ApifyInstagramCollection({ view = "discover", canCollect = true }: { view?: "discover" | "authors"; canCollect?: boolean }) {
  const [platform, setPlatform] = useState<"instagram" | "tiktok">("instagram");
  const [creators, setCreators] = useState<InstagramCreator[]>([]);
  const [hashtagGroup, setHashtagGroup] = useState("");
  const [author, setAuthor] = useState("");
  const [job, setJob] = useState<InstagramCollectionJob | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [summary, setSummary] = useState("");
  const [videos, setVideos] = useState<Video[]>([]);
  const [starting, setStarting] = useState(false);
  const [pending, setPending] = useState<InstagramCollectionJob[]>([]);

  useEffect(() => { void listInstagramCreators().then((result) => {
    if ("data" in result) { setCreators(result.data); setAuthor((current) => current || result.data[0]?.username || ""); }
    else setError(result.error);
  });
    if (canCollect) void pendingInstagramCollections().then((result) => {
      if ("data" in result) setPending(result.data);
      else setError(result.error);
    });
  }, [canCollect]);

  const accept = useCallback((progress: InstagramCollectionProgress) => {
    if (progress.state === "running") { setJob(progress.job); setPending((jobs) => jobs.some((entry) => entry.id === progress.job.id) ? jobs : [...jobs, progress.job]); setMessage(progress.message); return; }
    if (job) setPending((jobs) => jobs.filter((entry) => entry.id !== job.id));
    setJob(null); setMessage("");
    if (progress.kind === "creators") {
      setCreators(progress.creators); setAuthor((current) => current || progress.creators[0]?.username || "");
      setSummary(`Найдено авторов: ${progress.found}. Публикации сохранены в каталог: ${progress.saved}. Откройте раздел «Авторы» для сбора их роликов.`); return;
    }
    setVideos(progress.videos);
    setSummary(`Собрано роликов @${progress.author}: ${progress.collected}. Сохранено в каталог: ${progress.saved}.`);
  }, [job]);

  useEffect(() => {
    if (!job) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      const result = await pollInstagramCollection(job).catch(() => ({ error: "Не удалось проверить задание. Повторите проверку, не запускайте новый сбор." }));
      if (cancelled) return;
      if ("error" in result) { setError(result.error); setJob(null); } else accept(result.data);
    }, 3_000);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [job, accept]);

  async function discover(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); const form = new FormData(event.currentTarget);
    setStarting(true); setError(""); setSummary(""); setVideos([]);
    const result = await discoverInstagramCreators({ hashtag: String(form.get("hashtag") ?? ""), seedLimit: Number(form.get("seedLimit")) })
      .catch(() => ({ error: "Связь прервалась. Обновите список заданий перед повторным запуском." }));
    setStarting(false); if ("error" in result) setError(result.error); else accept(result.data);
  }

  async function collect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); const form = new FormData(event.currentTarget);
    setStarting(true); setError(""); setSummary(""); setVideos([]);
    const result = await collectInstagramAuthorVideos({ author: selectedAuthor, days: Number(form.get("days")),
      perAuthorLimit: Number(form.get("perAuthorLimit")), hashtag: String(form.get("hashtagFilter") ?? "") })
      .catch(() => ({ error: "Связь прервалась. Обновите список заданий перед повторным запуском." }));
    setStarting(false); if ("error" in result) setError(result.error); else accept(result.data);
  }

  const busy = starting || job !== null;
  const groups = Array.from(new Set(creators.flatMap((creator) => creator.hashtags))).sort((a,b) => a.localeCompare(b));
  const visibleCreators = hashtagGroup ? creators.filter((creator) => creator.hashtags.includes(hashtagGroup)) : creators;
  const selectedAuthor = visibleCreators.some((creator) => creator.username === author) ? author : visibleCreators[0]?.username ?? "";
  const currentCreator = creators.find((creator) => creator.username === selectedAuthor);
  async function refreshJobs() {
    const result = await pendingInstagramCollections();
    if ("data" in result) setPending(result.data); else setError(result.error);
  }
  return <>
    {view === "discover" && <div className="source-picker" role="group" aria-label="Платформа">
      {(["instagram", "tiktok"] as const).map((value) => <button key={value} type="button" className="source-button"
        aria-pressed={platform === value} onClick={() => setPlatform(value)}>{value === "instagram" ? "Instagram" : "TikTok"}</button>)}
    </div>}

    {platform === "tiktok" ? <section className="panel pilot-form"><h2>TikTok</h2>
      <p>Видео TikTok отделены в разделе «Поиск видео». Массовый внешний сбор TikTok пока не подключён — здесь не показываются тестовые результаты.</p>
    </section> : <>
      {view === "discover" && <form className="panel pilot-form" onSubmit={discover}>
        <h2><Instagram size={18} /> 1. Найти авторов по хэштегу</h2>
        <div className="pilot-fields">
          <label>Хэштег<input name="hashtag" required maxLength={81} placeholder="#aidrama" disabled={busy} /></label>
          <label>Стартовых публикаций<select name="seedLimit" defaultValue="100" disabled={busy}>
            <option value="50">50</option><option value="100">100</option><option value="200">200</option>
          </select></label>
        </div>
        <div className="pilot-actions"><span>Авторы и публикации сохранятся в базе.</span>
          <button className="button primary" type="submit" disabled={busy}><Search size={16} />{busy ? "Собираем…" : "Найти авторов"}</button></div>
      </form>}

      {view === "authors" && <>
      <section className="panel pilot-form">
        <h2>Библиотека авторов · {visibleCreators.length}</h2>
        <p>Общая библиотека команды. Выберите хэштег и аккаунт для сбора Reels.</p>
        <label>Авторы по хэштегу<select value={hashtagGroup} disabled={busy} onChange={(event) => setHashtagGroup(event.target.value)}>
          <option value="">Все хэштеги · {creators.length}</option>
          {groups.map((tag) => <option key={tag} value={tag}>#{tag} · {creators.filter((creator) => creator.hashtags.includes(tag)).length}</option>)}
        </select></label>
        {!creators.length && <p>Найдите авторов в разделе «Массовый поиск».</p>}
        <div className="source-picker" role="group" aria-label="Авторы">
          {visibleCreators.map((creator) => <button key={creator.username} className="source-button"
            aria-pressed={creator.username === selectedAuthor} disabled={busy} onClick={() => setAuthor(creator.username)}>@{creator.username}</button>)}
        </div>
        {currentCreator && <p>Хэштеги: {currentCreator.hashtags.map((tag) => `#${tag}`).join(", ") || "не указаны"}. Последний сбор: {currentCreator.lastCollectedAt
          ? new Date(currentCreator.lastCollectedAt).toLocaleString("ru-RU") : "ещё не запускался"}.</p>}
      </section>
      {canCollect && <form className="panel pilot-form" onSubmit={collect}>
        <h2>2. Собрать ролики выбранного автора</h2>
        <div className="pilot-fields">
          <label>Автор<select value={selectedAuthor} onChange={(event) => setAuthor(event.target.value)} required disabled={busy || !visibleCreators.length}>
            {!visibleCreators.length && <option value="">Сначала найдите авторов</option>}
            {visibleCreators.map((creator) => <option value={creator.username} key={creator.username}>@{creator.username}</option>)}
          </select></label>
          <label>Период<select name="days" defaultValue="90" disabled={busy}>
            <option value="7">Неделя</option><option value="10">10 дней</option><option value="30">Месяц</option>
            <option value="60">2 месяца</option><option value="90">3 месяца</option>
          </select></label>
          <label>Хэштег в выдаче — необязательно<input name="hashtagFilter" placeholder="#aidrama" disabled={busy} /></label>
          <label>Максимум роликов<select name="perAuthorLimit" defaultValue="100" disabled={busy}>
            <option value="50">50</option><option value="100">100</option><option value="200">200</option>
          </select></label>
        </div>
        <div className="pilot-actions"><span>Сначала сохраняем все ролики в каталог, затем применяем фильтр.</span>
          <button className="button primary" type="submit" disabled={busy || !selectedAuthor}>{busy ? "Собираем…" : "Собрать ролики"}</button></div>
      </form>}
      </>}
    </>}

    {canCollect && ((pending.length > 0 || job) ? <section className="panel pilot-form">
      <h2>Незавершённые задания</h2>
      <p>После закрытия вкладки Apify продолжает сбор. Возобновите проверку, чтобы сохранить результат в каталог.</p>
      <button className="button quiet" type="button" disabled={busy} onClick={() => void refreshJobs()}>Обновить задания</button>
      {pending.map((entry) => <button className="button quiet" type="button" key={entry.id} disabled={busy}
        onClick={() => { setError(""); setJob(entry); }}>Продолжить задание {entry.id.slice(0, 8)}</button>)}
      {error && job === null && pending.length === 0 && <p>Обновите задания, прежде чем запускать сбор повторно.</p>}
    </section> : <button className="button quiet" type="button" disabled={busy} onClick={() => void refreshJobs()}>Проверить незавершённые задания</button>)}
    {message && <p className="notice" role="status">{message}</p>}
    {error && <p className="notice error" role="alert">{error}</p>}
    {summary && <p className="notice" role="status">{summary}</p>}
    {videos.length > 0 && <section className="results-section" aria-label="Результаты Instagram">
      <div className="pilot-result-summary"><span>В выдаче: {videos.length}</span><span>По просмотрам</span></div>
      <div className="video-grid">{videos.map((video) => <article className="panel pilot-card" key={video.id}>
        <h3>{video.title || "Публикация Instagram"}</h3><span className="video-author">@{video.author}</span>
        {video.description && <p>{video.description}</p>}
        <dl className="pilot-metadata"><div><dt>Просмотры</dt><dd>{video.views === null ? "Нет данных" : formatter.format(video.views)}</dd></div>
          <div><dt>Лайки</dt><dd>{video.likes === null ? "Нет данных" : formatter.format(video.likes)}</dd></div></dl>
        {video.url && <a href={video.url} target="_blank" rel="noreferrer">Открыть в Instagram</a>}
      </article>)}</div>
    </section>}
  </>;
}
