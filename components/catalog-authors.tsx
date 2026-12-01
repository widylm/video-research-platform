"use client";

import { useEffect, useMemo, useState } from "react";
import { listCatalogAuthors, removeCatalogHashtag, type CatalogAuthor } from "@/app/actions/catalog-authors";

export function CatalogAuthors({ canEdit, onSearch }: { canEdit: boolean;
  onSearch: (platform: "instagram" | "tiktok", username: string, hashtag: string) => void }) {
  const [authors, setAuthors] = useState<CatalogAuthor[]>([]);
  const [platform, setPlatform] = useState<"instagram" | "tiktok">("instagram");
  const [hashtag, setHashtag] = useState("");
  const [username, setUsername] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    void listCatalogAuthors().then((result) => {
      if ("data" in result) setAuthors(result.data);
      else setError(result.error);
    });
  }, []);

  const platformAuthors = useMemo(() => authors.filter((author) => author.platform === platform), [authors, platform]);
  const groups = useMemo(() => Array.from(new Set(platformAuthors.flatMap((author) => author.hashtags)))
    .sort((a, b) => a.localeCompare(b)), [platformAuthors]);
  const selectedTag = groups.includes(hashtag) ? hashtag : "";
  const visible = selectedTag ? platformAuthors.filter((author) => author.hashtags.includes(selectedTag)) : platformAuthors;
  const selectedName = visible.some((author) => author.username === username) ? username : visible[0]?.username ?? "";
  const selected = visible.find((author) => author.username === selectedName);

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
    <p>Авторы добавляются после массового поиска. Выберите аккаунт и, при необходимости, хэштег: покажем уже сохранённые ролики без повторного запуска поиска.</p>
    <div className="source-picker" role="group" aria-label="Платформа авторов">
      {(["instagram", "tiktok"] as const).map((value) => <button key={value} type="button"
        className="source-button" aria-pressed={platform === value} onClick={() => { setPlatform(value); setHashtag(""); setUsername(""); }}>
        {value === "instagram" ? "Instagram" : "TikTok"} · {authors.filter((author) => author.platform === value).length}
      </button>)}
    </div>
    <div className="pilot-fields">
      <label>Хэштег<select value={selectedTag} onChange={(event) => { setHashtag(event.target.value); setUsername(""); }}>
        <option value="">Все хэштеги · {platformAuthors.length} авторов</option>
        {groups.map((tag) => <option key={tag} value={tag}>#{tag} · {platformAuthors.filter((author) => author.hashtags.includes(tag)).length}</option>)}
      </select></label>
      <label>Автор<select value={selectedName} onChange={(event) => setUsername(event.target.value)}>
        {!visible.length && <option value="">Авторов пока нет</option>}
        {visible.map((author) => <option key={author.username} value={author.username}>@{author.username}</option>)}
      </select></label>
    </div>
    <div className="pilot-actions">
      {selected && <button className="button primary" type="button" disabled={busy}
        onClick={() => onSearch(platform, selected.username, selectedTag)}>Показать сохранённые видео</button>}
      {selectedTag && canEdit && <button className="button secondary" type="button" disabled={busy}
        onClick={() => void removeTag()}>Удалить хэштег #{selectedTag}</button>}
    </div>
    {selected && <p>@{selected.username} · {selected.hashtags.length
      ? selected.hashtags.map((tag) => `#${tag}`).join(", ") : "Без хэштега"}</p>}
    {notice && <p className="notice" role="status">{notice}</p>}
    {error && <p className="notice error" role="alert">{error}</p>}
  </section>;
}
