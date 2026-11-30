"use client";

import { Instagram, Search } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import {
  collectInstagramAuthorVideos, discoverInstagramCreators, listInstagramCreators, pollInstagramCollection,
  type InstagramCollectionJob, type InstagramCollectionProgress, type InstagramCreator,
} from "@/app/actions/apify-instagram";
import type { Video } from "@/lib/videos";

const formatter = new Intl.NumberFormat("ru-RU");

export function ApifyInstagramCollection() {
  const [platform, setPlatform] = useState<"instagram" | "tiktok">("instagram");
  const [creators, setCreators] = useState<InstagramCreator[]>([]);
  const [author, setAuthor] = useState("");
  const [job, setJob] = useState<InstagramCollectionJob | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [summary, setSummary] = useState("");
  const [videos, setVideos] = useState<Video[]>([]);
  const [starting, setStarting] = useState(false);

  useEffect(() => { void listInstagramCreators().then((result) => {
    if ("data" in result) { setCreators(result.data); setAuthor((current) => current || result.data[0]?.username || ""); }
  }); }, []);

  function accept(progress: InstagramCollectionProgress) {
    if (progress.state === "running") { setJob(progress.job); setMessage(progress.message); return; }
    setJob(null); setMessage("");
    if (progress.kind === "creators") {
      setCreators(progress.creators); setAuthor((current) => current || progress.creators[0]?.username || "");
      setSummary(`Найдено авторов: ${progress.found}. Публикации сохранены в каталог: ${progress.saved}.`); return;
    }
    setVideos(progress.videos);
    setSummary(`Собрано роликов @${progress.author}: ${progress.collected}. Сохранено в каталог: ${progress.saved}.`);
  }

  useEffect(() => {
    if (!job) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      const result = await pollInstagramCollection(job);
      if (cancelled) return;
      if ("error" in result) { setError(result.error); setJob(null); } else accept(result.data);
    }, 3_000);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [job]);

  async function discover(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); const form = new FormData(event.currentTarget);
    setStarting(true); setError(""); setSummary(""); setVideos([]);
    const result = await discoverInstagramCreators({ hashtag: String(form.get("hashtag") ?? ""), seedLimit: Number(form.get("seedLimit")) });
    setStarting(false); if ("error" in result) setError(result.error); else accept(result.data);
  }

  async function collect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); const form = new FormData(event.currentTarget);
    setStarting(true); setError(""); setSummary(""); setVideos([]);
    const result = await collectInstagramAuthorVideos({ author, days: Number(form.get("days")),
      perAuthorLimit: Number(form.get("perAuthorLimit")), hashtag: String(form.get("hashtagFilter") ?? "") });
    setStarting(false); if ("error" in result) setError(result.error); else accept(result.data);
  }

  const busy = starting || job !== null;
  return <>
    <div className="source-picker" role="group" aria-label="Платформа">
      {(["instagram", "tiktok"] as const).map((value) => <button key={value} type="button" className="source-button"
        aria-pressed={platform === value} onClick={() => setPlatform(value)}>{value === "instagram" ? "Instagram" : "TikTok"}</button>)}
    </div>

    {platform === "tiktok" ? <section className="panel pilot-form"><h2>TikTok</h2>
      <p>Видео TikTok отделены в разделе «Поиск видео». Массовый внешний сбор TikTok пока не подключён — здесь не показываются тестовые результаты.</p>
    </section> : <>
      <form className="panel pilot-form" onSubmit={discover}>
        <h2><Instagram size={18} /> 1. Найти авторов по хэштегу</h2>
        <div className="pilot-fields">
          <label>Хэштег<input name="hashtag" required maxLength={81} placeholder="#aidrama" disabled={busy} /></label>
          <label>Стартовых публикаций<select name="seedLimit" defaultValue="100" disabled={busy}>
            <option value="50">50</option><option value="100">100</option><option value="200">200</option>
          </select></label>
        </div>
        <div className="pilot-actions"><span>Авторы и публикации сохранятся в базе.</span>
          <button className="button primary" type="submit" disabled={busy}><Search size={16} />{busy ? "Собираем…" : "Найти авторов"}</button></div>
      </form>

      <form className="panel pilot-form" onSubmit={collect}>
        <h2>2. Собрать ролики выбранного автора</h2>
        <div className="pilot-fields">
          <label>Автор<select value={author} onChange={(event) => setAuthor(event.target.value)} required disabled={busy || !creators.length}>
            {!creators.length && <option value="">Сначала найдите авторов</option>}
            {creators.map((creator) => <option value={creator.username} key={creator.username}>@{creator.username}</option>)}
          </select></label>
          <label>Период<select name="days" defaultValue="30" disabled={busy}>
            <option value="7">Неделя</option><option value="10">10 дней</option><option value="30">Месяц</option>
            <option value="60">2 месяца</option><option value="90">3 месяца</option>
          </select></label>
          <label>Хэштег в выдаче — необязательно<input name="hashtagFilter" placeholder="#aidrama" disabled={busy} /></label>
          <label>Максимум роликов<select name="perAuthorLimit" defaultValue="100" disabled={busy}>
            <option value="50">50</option><option value="100">100</option><option value="200">200</option>
          </select></label>
        </div>
        <div className="pilot-actions"><span>Сначала сохраняем все ролики в каталог, затем применяем фильтр.</span>
          <button className="button primary" type="submit" disabled={busy || !author}>{busy ? "Собираем…" : "Собрать ролики"}</button></div>
      </form>
    </>}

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
