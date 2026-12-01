"use client";

import { useEffect, useMemo, useState } from "react";
import { countCatalogAuthorVideos, listCatalogAuthors, removeCatalogHashtag, type CatalogAuthor } from "@/app/actions/catalog-authors";
import { collectInstagramAuthorVideos, pendingInstagramProfileCollections, pollInstagramCollection,
  type InstagramCollectionJob } from "@/app/actions/apify-instagram";
import { pollTikTokAuthorCollection, startTikTokAuthorCollection } from "@/app/actions/tiktok-author";

type Collection = { platform: "instagram"; job: InstagramCollectionJob; author: string }
  | { platform: "tiktok"; token: string; author: string; pages: number; collected: number };

export function CatalogAuthors({ canEdit, onSearch }: { canEdit: boolean;
  onSearch: (platform: "instagram" | "tiktok", username: string, hashtag: string) => void }) {
  const [authors, setAuthors] = useState<CatalogAuthor[]>([]);
  const [platform, setPlatform] = useState<"instagram" | "tiktok">("instagram");
  const [hashtag, setHashtag] = useState("");
  const [username, setUsername] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [days, setDays] = useState<7 | 10 | 30 | 90>(90);
  const [collection, setCollection] = useState<Collection | null>(null);
  const [collectionPaused, setCollectionPaused] = useState(false);
  const [starting, setStarting] = useState(false);
  const [restored, setRestored] = useState(false);
  const [counts, setCounts] = useState<{ total: number; matching: number } | null>(null);
  const [countRefresh, setCountRefresh] = useState(0);

  useEffect(() => {
    void listCatalogAuthors().then((result) => {
      if ("data" in result) setAuthors(result.data);
      else setError(result.error);
    });
  }, []);

  useEffect(() => {
    let active = true;
    async function restore() {
      let found = false;
      try {
        const saved = sessionStorage.getItem("kadr.author-collection.v1");
        if (saved) {
          const value = JSON.parse(saved) as Collection;
          if (value && (value.platform === "instagram" && typeof value.job?.id === "string"
            || value.platform === "tiktok" && typeof value.token === "string")) {
            if (active) setCollection(value);
            found = true;
          }
        }
      } catch { /* The current page still works without browser storage. */ }
      if (!found && canEdit) {
        const pending = await pendingInstagramProfileCollections().catch(() => null);
        if (active && pending && "data" in pending && pending.data[0]) {
          const job = pending.data[0];
          setCollection({ platform: "instagram", job: { id: job.id }, author: job.author });
          setDays(([7, 10, 30, 90] as const).includes(job.days as 7 | 10 | 30 | 90)
            ? job.days as 7 | 10 | 30 | 90 : 90);
          setNotice(`Продолжаем незавершённый сбор Reels @${job.author}…`);
        }
      }
      if (active) setRestored(true);
    }
    void restore();
    return () => { active = false; };
  }, [canEdit]);

  useEffect(() => {
    if (!restored) return;
    try {
      if (collection) sessionStorage.setItem("kadr.author-collection.v1", JSON.stringify(collection));
      else sessionStorage.removeItem("kadr.author-collection.v1");
    } catch { /* Polling continues while the tab remains open. */ }
  }, [collection, restored]);

  const platformAuthors = useMemo(() => authors.filter((author) => author.platform === platform), [authors, platform]);
  const groups = useMemo(() => Array.from(new Set(platformAuthors.flatMap((author) => author.hashtags)))
    .sort((a, b) => a.localeCompare(b)), [platformAuthors]);
  const selectedTag = groups.includes(hashtag) ? hashtag : "";
  const visible = selectedTag ? platformAuthors.filter((author) => author.hashtags.includes(selectedTag)) : platformAuthors;
  const selectedName = visible.some((author) => author.username === username) ? username : visible[0]?.username ?? "";
  const selected = visible.find((author) => author.username === selectedName);

  useEffect(() => {
    if (!selectedName) return;
    let active = true;
    void countCatalogAuthorVideos({ platform, username: selectedName, ...(selectedTag ? { hashtag: selectedTag } : {}) })
      .then((result) => { if (active) setCounts("data" in result ? result.data : null); });
    return () => { active = false; };
  }, [platform, selectedName, selectedTag, countRefresh]);

  useEffect(() => {
    if (!collection || collectionPaused) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        if (collection.platform === "instagram") {
          const result = await pollInstagramCollection(collection.job);
          if (cancelled) return;
          if ("error" in result) throw new Error(result.error);
          if (result.data.state === "running") {
            setNotice(result.data.message);
            setCollection({ ...collection, job: result.data.job });
          } else {
            setCollection(null);
            setCountRefresh((current) => current + 1);
            setNotice(`Reels @${collection.author} собраны: ${result.data.kind === "videos" ? result.data.collected : 0}. Откройте сохранённые видео автора.`);
            if (result.data.kind === "videos") setAuthors((current) => current.map((author) => author.platform === "instagram"
              && author.username === collection.author ? { ...author, lastProfileCollectedAt: new Date().toISOString(), lastProfilePeriodDays: days } : author));
          }
        } else {
          const result = await pollTikTokAuthorCollection(collection.token);
          if (cancelled) return;
          if ("error" in result) throw new Error(result.error);
          if (result.data.state === "running") {
            setCollection({ ...collection, token: result.data.token, pages: result.data.pages, collected: result.data.collected });
            setNotice(`Получено роликов: ${result.data.collected}. Страниц: ${result.data.pages}.`);
          } else {
            setCollection(null);
            setCountRefresh((current) => current + 1);
            setNotice(result.data.truncated
              ? `Сохранено ${result.data.saved} роликов. Достигнут лимит страниц; выдача может быть неполной.`
              : `Сохранено ${result.data.saved} роликов @${collection.author}. Откройте их в каталоге.`);
            if (!result.data.truncated) setAuthors((current) => current.map((author) => author.platform === "tiktok"
              && author.username === collection.author ? { ...author, lastProfileCollectedAt: new Date().toISOString(), lastProfilePeriodDays: days } : author));
          }
        }
      } catch (cause) {
        if (cancelled) return;
        const message = cause instanceof Error ? cause.message : "Сбор прервался.";
        if (/Server Action .* was not found/i.test(message)) {
          try {
            const lastReload = Number(sessionStorage.getItem("kadr.action-reload-at") ?? 0);
            if (Date.now() - lastReload > 120_000) {
              sessionStorage.setItem("kadr.action-reload-at", String(Date.now()));
              window.location.reload();
              return;
            }
          } catch { /* Leave the retry button available if browser storage is blocked. */ }
        }
        setError(message); setCollectionPaused(true);
      }
    }, collection.platform === "instagram" ? 3_000 : 500);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [collection, collectionPaused, days]);

  async function collectProfile() {
    if (!selected || !canEdit || starting || collection) return;
    const recent = selected.lastProfileCollectedAt && selected.lastProfilePeriodDays != null
      && Date.now() - Date.parse(selected.lastProfileCollectedAt) < 86_400_000
      && selected.lastProfilePeriodDays >= days;
    const force = Boolean(recent && window.confirm(`@${selected.username} уже собирался за этот период меньше суток назад. Повторный запуск потратит кредиты API. Собрать ещё раз?`));
    if (recent && !force) { setNotice("Свежий сбор уже сохранён. Нажмите «Показать сохранённые видео»."); return; }
    setStarting(true); setError(""); setNotice("");
    try {
      if (platform === "instagram") {
        const result = await collectInstagramAuthorVideos({ author: selected.username, days, perAuthorLimit: 200, hashtag: "", force });
        if ("error" in result) throw new Error(result.error);
        if (result.data.state === "running") { setCollection({ platform, job: result.data.job, author: selected.username }); setNotice(result.data.message); }
        else setNotice("Свежий сбор уже сохранён. Откройте видео автора.");
      } else {
        const result = await startTikTokAuthorCollection({ author: selected.username, days, force });
        if ("error" in result) throw new Error(result.error);
        if (result.data.state === "running") { setCollection({ platform, token: result.data.token, author: selected.username, pages: 0, collected: 0 }); setNotice("Начинаем сбор TikTok…"); }
        else setNotice("Свежий сбор уже сохранён. Откройте видео автора.");
      }
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Не удалось запустить сбор автора."); }
    finally { setStarting(false); }
  }

  async function removeTag() {
    if (!selectedTag || !window.confirm(`Удалить #${selectedTag} из каталога авторов ${platform === "instagram" ? "Instagram" : "TikTok"}? Ролики останутся в каталоге.`)) return;
    setBusy(true); setError(""); setNotice("");
    const result = await removeCatalogHashtag({ platform, hashtag: selectedTag });
    if ("error" in result) setError(result.error);
    else {
      setAuthors((current) => current.map((author) => author.platform === platform
        ? { ...author, hashtags: author.hashtags.filter((tag) => tag !== selectedTag) } : author));
      setHashtag("");
      setNotice(`Хэштег #${selectedTag} удалён из каталога авторов. Ролики сохранены.`);
    }
    setBusy(false);
  }

  return <section className="panel pilot-form">
    <h2>Каталог авторов</h2>
    <p>Выберите аккаунт: сохранённые ролики откроются сразу. «Собрать новые» загрузит ролики автора за период и добавит их в каталог; выбранный хэштег отфильтрует их при просмотре.</p>
    <div className="source-picker" role="group" aria-label="Платформа авторов">
      {(["instagram", "tiktok"] as const).map((value) => <button key={value} type="button"
        className="source-button" aria-pressed={platform === value} disabled={Boolean(collection) || starting}
        onClick={() => { setPlatform(value); setHashtag(""); setUsername(""); }}>
        {value === "instagram" ? "Instagram" : "TikTok"} · {authors.filter((author) => author.platform === value).length}
      </button>)}
    </div>
    <div className="pilot-fields">
      <label>Хэштег<select value={selectedTag} disabled={Boolean(collection) || starting} onChange={(event) => { setHashtag(event.target.value); setUsername(""); }}>
        <option value="">Все хэштеги · {platformAuthors.length} авторов</option>
        {groups.map((tag) => <option key={tag} value={tag}>#{tag} · {platformAuthors.filter((author) => author.hashtags.includes(tag)).length}</option>)}
      </select></label>
      <label>Автор<select value={selectedName} disabled={Boolean(collection) || starting} onChange={(event) => setUsername(event.target.value)}>
        {!visible.length && <option value="">Авторов пока нет</option>}
        {visible.map((author) => <option key={author.username} value={author.username}>@{author.username}</option>)}
      </select></label>
    </div>
    <div className="pilot-actions">
      {selected && <button className="button primary" type="button" disabled={busy || Boolean(collection)}
        onClick={() => onSearch(platform, selected.username, selectedTag)}>Показать сохранённые видео</button>}
      {selectedTag && canEdit && <button className="button secondary" type="button" disabled={busy}
        onClick={() => void removeTag()}>Удалить хэштег #{selectedTag}</button>}
    </div>
    {canEdit && selected && <div className="pilot-actions">
      <label>Новые видео за период <select value={days} disabled={Boolean(collection) || starting}
        onChange={(event) => setDays(Number(event.target.value) as typeof days)}>
        <option value={7}>7 дней</option><option value={10}>10 дней</option><option value={30}>30 дней</option><option value={90}>90 дней</option>
      </select></label>
      <button className="button secondary" type="button" disabled={starting || Boolean(collection)} onClick={() => void collectProfile()}>
        {starting || collection ? "Собираем…" : "Собрать новые видео автора"}
      </button>
      {collection && collectionPaused && <button className="button secondary" type="button" onClick={() => { setError(""); setCollectionPaused(false); }}>
        Продолжить проверку
      </button>}
    </div>}
    {canEdit && <p className="field-hint">Новый сбор обращается к Apify для Instagram или ScrapeCreators для TikTok и расходует лимит API. Повторный сбор за тот же период в течение суток требует подтверждения.</p>}
    {selected && <p>@{selected.username} · {selected.hashtags.length
      ? selected.hashtags.map((tag) => `#${tag}`).join(", ") : "Без хэштега"}. Последний сбор профиля: {selected.lastProfileCollectedAt
        ? new Date(selected.lastProfileCollectedAt).toLocaleDateString("ru-RU") : "не проводился"}.</p>}
    {selected && counts && <p className="notice" role="status">Сохранено у @{selected.username}: {counts.total} роликов.
      {selectedTag && ` С #${selectedTag}: ${counts.matching}. Остальные скрыты выбранным хэштегом.`}</p>}
    {notice && <p className="notice" role="status">{notice}</p>}
    {error && <p className="notice error" role="alert">{error}</p>}
  </section>;
}
