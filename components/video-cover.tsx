"use client";

import Image from "next/image";
import { Film, Play } from "lucide-react";
import { useState } from "react";
import type { Video } from "@/lib/videos";

export function VideoCover({ video, onPlay }: {video:Video; onPlay?:()=>void}) {
  const [failed,setFailed] = useState(false);
  const content = <>
    {video.coverUrl && !failed ? <Image src={video.coverUrl} alt={`Обложка: ${video.title}`} width={400} height={225}
      unoptimized className="video-cover-image" onError={() => setFailed(true)} />
      : <span className="video-cover-placeholder"><Film size={25}/><span>Обложка пока не сохранена</span></span>}
    {onPlay && <span className="video-cover-play"><Play size={22} fill="currentColor"/></span>}
  </>;
  return onPlay ? <button className="video-cover" type="button" aria-label={`Воспроизвести: ${video.title}`} onClick={onPlay}>{content}</button>
    : <div className="video-cover">{content}</div>;
}
