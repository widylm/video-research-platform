"use client";

import { Search } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import {
  pollInstagramCollection,
  startInstagramCollection,
  listInstagramCreators,
  type InstagramCollectionJob,
  type InstagramCollectionProgress,
  type InstagramCreator,
} from "@/app/actions/apify-instagram";
import type { Video } from "@/lib/videos";

const formatter = new Intl.NumberFormat("ru-RU");

export function ApifyInstagramCollection() {
  const [job, setJob] = useState<InstagramCollectionJob | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [videos, setVideos] = useState<Video[]>([]);
  const [summary, setSummary] = useState("");
  const [starting, setStarting] = useState(false);
  const [creators, setCreators] = useState<InstagramCreator[]>([]);

  useEffect(() => {
    void listInstagramCreators().then((result) => {
      if ("data" in result) setCreators(result.data);
    });
  }, []);

  function accept(progress: InstagramCollectionProgress) {
    if (progress.state === "running") {
      setJob(progress.job);
      setMessage(progress.message);
      return;
    }
    setJob(null);
    setVideos(progress.videos);
    setMessage("");
    setSummary(`Проверено авторов: ${progress.authors}. Получено роликов: ${progress.collected}. Сохранено в каталог: ${progress.saved}.`);
    void listInstagramCreators().then((result) => {
      if ("data" in result) setCreators(result.data);
    });
  }

  useEffect(() => {
    if (!job) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      const result = await pollInstagramCollection(job);
      if (cancelled) return;
      if ("error" in result) {
        setError(result.error);
        setJob(null);
      } else accept(result.data);
    }, 3_000);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [job]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setStarting(true);
    setError("");
    setVideos([]);
    setSummary("");
    const result = await startInstagramCollection({
      hashtag: String(form.get("hashtag") ?? ""),
      days: Number(form.get("days")),
      seedLimit: Number(form.get("seedLimit")),
      maxAuthors: Number(form.get("maxAuthors")),
      perAuthorLimit: Number(form.get("perAuthorLimit")),
      topLimit: Number(form.get("topLimit")),
    });
    setStarting(false);
    if ("error" in result) setError(result.error);
    else accept(result.data);
  }

  const busy = starting || job !== null;
  return <>
    <form className="panel pilot-form" onSubmit={submit}>
      <div className="pilot-fields">
        <label>Хэштег<input name="hashtag" required maxLength={81} defaultValue="#aidrama" disabled={busy} /></label>
        <label>Период, дней<input name="days" type="number" min={1} max={365} defaultValue={90} disabled={busy} /></label>
        <label>Стартовых публикаций<input name="seedLimit" type="number" min={10} max={200} defaultValue={100} disabled={busy} /></label>
        <label>Макс. авторов<input name="maxAuthors" type="number" min={1} max={200} defaultValue={100} disabled={busy} /></label>
        <label>Reels на автора<input name="perAuthorLimit" type="number" min={1} max={200} defaultValue={100} disabled={busy} /></label>
        <label>Показать топ<input name="topLimit" type="number" min={1} max={100} defaultValue={100} disabled={busy} /></label>
      </div>
      <div className="pilot-actions">
        <span>Хэштег → авторы → Reels авторов → фильтрация и сортировка</span>
        <button className="button primary" type="submit" disabled={busy}>
          <Search size={16} />{busy ? "Собираем…" : "Запустить сбор"}
        </button>
      </div>
    </form>
    {message && <p className="notice" role="status">{message}</p>}
    {error && <p className="notice error" role="alert">{error}</p>}
    {summary && <p className="notice" role="status">{summary}</p>}
    {creators.length > 0 && <section className="panel pilot-form" aria-label="Коллекция авторов">
      <h2>Авторы в базе · {creators.length}</h2>
      <p>{creators.map((creator) => `@${creator.username}`).join(", ")}</p>
    </section>}
    {videos.length > 0 && <section className="results-section" aria-label="Результаты Instagram">
      <div className="pilot-result-summary"><span>Найдено в каталоге: {videos.length}</span><span>Отсортировано по просмотрам</span></div>
      <div className="video-grid">
        {videos.map((video) => <article className="panel pilot-card" key={video.id}>
          <h3>{video.title}</h3>
          <span className="video-author">{video.author ? `@${video.author}` : "Автор не указан"}</span>
          {video.description && <p>{video.description}</p>}
          <dl className="pilot-metadata">
            <div><dt>Просмотры</dt><dd>{video.views === null ? "Нет данных" : formatter.format(video.views)}</dd></div>
            <div><dt>Лайки</dt><dd>{video.likes === null ? "Нет данных" : formatter.format(video.likes)}</dd></div>
          </dl>
          {video.url && <a href={video.url} target="_blank" rel="noreferrer">Открыть в Instagram</a>}
        </article>)}
      </div>
    </section>}
  </>;
}
