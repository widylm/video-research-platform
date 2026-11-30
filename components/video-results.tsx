"use client";

import {
  CalendarDays, Eye, Film, Heart, LayoutGrid, List, SearchX, MessageCircle,
} from "lucide-react";
import { platformNames, sortOptions, videoLabel, type Sort, type Video } from "@/lib/videos";
import { InlineVideo } from "./inline-video";
import { MetricHighlightSettings, useMetricHighlights } from "./metric-highlights";
import { metricTone } from "@/lib/metric-highlights";

export const formatNumber = new Intl.NumberFormat("ru-RU");
const dateFormat = new Intl.DateTimeFormat("ru-RU", { dateStyle: "medium", timeZone: "UTC" });

export function PlatformBadge({ platform }: { platform: Video["platform"] }) {
  return <span className="platform-badge"><span aria-hidden="true" />{platformNames[platform]}</span>;
}

function PublicationDate({ value }: { value: string | null }) {
  return value ? <time dateTime={value}>{dateFormat.format(new Date(value))}</time>
    : <span className="unknown-value">Нет данных</span>;
}

function count(value: number | null, formatter = formatNumber) {
  return value === null ? "Нет данных" : formatter.format(value);
}

const metricLabels={views:"Просмотры",likes:"Лайки",comments:"Комментарии"} as const;
export function MetricNumber({metric,value,labelled=false}:{metric:keyof typeof metricLabels;value:number|null|undefined;labelled?:boolean}){
  const {thresholds}=useMetricHighlights();
  const label=metricLabels[metric];
  return <span className={`metric-value ${metricTone(value,thresholds[metric])}`} aria-label={`${label}: ${count(value??null)}`}>
    {labelled && `${label}: `}<strong>{count(value??null)}</strong>
  </span>;
}
export function VideoMetrics({ video, full = false }: { video: Video; full?: boolean }) {
  return <div className="video-metrics">
    <span><Eye size={16} aria-hidden="true"/><MetricNumber metric="views" value={video.views} labelled/></span>
    <span><Heart size={15} aria-hidden="true"/><MetricNumber metric="likes" value={video.likes} labelled/></span>
    <span><MessageCircle size={15} aria-hidden="true"/><MetricNumber metric="comments" value={video.comments} labelled/></span>
    {full && <span><CalendarDays size={16} aria-hidden="true" /><PublicationDate value={video.publishedAt} /></span>}
  </div>;
}

interface Props {
  videos: Video[];
  favorites: string[];
  view: "grid" | "table";
  sort: Sort;
  busy: boolean;
  emptyHint: string;
  onView: (view: Props["view"]) => void;
  onSort: (sort: Sort) => void;
  onOpen: (video: Video) => void;
  onFavorite: (video: Video) => void;
}

function FavoriteButton({ video, title, saved, busy, onFavorite }: {
  video: Video;
  title: string;
  saved: boolean;
  busy: boolean;
  onFavorite: Props["onFavorite"];
}) {
  return <button className={`icon-button favorite-button${saved ? " saved" : ""}`}
    aria-label={saved ? `Убрать из избранного: ${title}` : `В избранное: ${title}`}
    aria-pressed={saved} disabled={busy} onClick={() => onFavorite(video)}>
    <Heart size={17} fill={saved ? "currentColor" : "none"} />
  </button>;
}

type EntryProps = Pick<Props, "busy" | "onOpen" | "onFavorite"> & { video: Video; saved: boolean };

function VideoCard({ video, saved, busy, onOpen, onFavorite }: EntryProps) {
  const { title, author } = videoLabel(video);
  return <article className="panel video-card">
    <div className="video-card-header">
      <PlatformBadge platform={video.platform} />
      <FavoriteButton video={video} title={title} saved={saved} busy={busy} onFavorite={onFavorite} />
    </div>

    <InlineVideo video={video}/>
    <div className="video-body">
      <h3><button onClick={() => onOpen(video)}>{title}</button></h3>
      <p className="video-byline">
        <span className="video-author">{author || "Автор не указан"}</span>
        {video.publishedAt && <PublicationDate value={video.publishedAt} />}
      </p>
      {video.description && <p className="video-card-description">{video.description}</p>}
      {video.hashtags.length > 0 && <div className="tags catalog-tags">
        {video.hashtags.slice(0, 3).map((tag) => <span key={tag}>#{tag}</span>)}
      </div>}
      <VideoMetrics video={video} />
    </div>
  </article>;
}

function VideoTableRow({ video, saved, busy, onOpen, onFavorite }: EntryProps) {
  const { title, author } = videoLabel(video);
  return <tr>
    <td><button className="table-video" onClick={() => onOpen(video)}>{title}</button>
      {author && <small>{author}</small>}</td>
    <td><PlatformBadge platform={video.platform} /></td>
    <td><PublicationDate value={video.publishedAt} /></td>
    <td><MetricNumber metric="views" value={video.views}/></td><td><MetricNumber metric="likes" value={video.likes}/></td><td><MetricNumber metric="comments" value={video.comments}/></td>
    <td><FavoriteButton video={video} title={title} saved={saved} busy={busy} onFavorite={onFavorite} /></td>
  </tr>;
}

export function VideoResults(props: Props) {
  const { videos, favorites, view, sort, busy, emptyHint, onView, onSort, onOpen, onFavorite } = props;

  return <>
    <div className="results-toolbar">
      <span className="result-counter" role="status"><Film size={16} /> Найдено: {videos.length}</span>
      <div className="display-options">
        <label className="sort-label"><span className="sr-only">Сортировка</span>
          <select value={sort} disabled={busy} onChange={(event) => onSort(event.target.value as Sort)}>
            {Object.entries(sortOptions).map(([key, title]) => <option key={key} value={key}>{title}</option>)}
          </select>
        </label>
        <div className="view-toggle" role="group" aria-label="Вид результатов">
          <button className="icon-button" type="button" title="Плитка" aria-label="Плитка"
            aria-pressed={view === "grid"} onClick={() => onView("grid")}><LayoutGrid size={17} /></button>
          <button className="icon-button" type="button" title="Таблица" aria-label="Таблица"
            aria-pressed={view === "table"} onClick={() => onView("table")}><List size={17} /></button>
        </div>
      </div>
    </div>
    <MetricHighlightSettings/>
    {videos.length === 0 ? <div className="panel empty-state">
      <SearchX size={25} /><strong>Здесь пока нет видео</strong><p>{emptyHint}</p>
    </div> : view === "grid" ? <div className="video-grid">
      {videos.map((video) => <VideoCard key={video.id}
        video={video} saved={favorites.includes(video.id)} busy={busy}
        onOpen={onOpen} onFavorite={onFavorite}
      />)}
    </div> : <div className="panel table-scroll" tabIndex={0} role="region" aria-label="Таблица видео">
      <table>
        <thead><tr><th scope="col">Видео</th><th scope="col">Платформа</th><th scope="col">Дата</th>
          <th scope="col">Просмотры</th><th scope="col">Лайки</th><th scope="col">Комментарии</th><th scope="col"><span className="sr-only">Избранное</span></th>
        </tr></thead>
        <tbody>{videos.map((video) => <VideoTableRow key={video.id} video={video}
          saved={favorites.includes(video.id)} busy={busy} onOpen={onOpen} onFavorite={onFavorite} />)}</tbody>
      </table>
    </div>}
  </>;
}
