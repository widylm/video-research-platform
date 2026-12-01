"use client";
import {useEffect,useRef,useState} from "react";
import {officialEmbed,type Video} from "@/lib/videos";
import {EmbeddedVideo} from "./embedded-video";

export function InlineVideo({video}:{video:Video}){
  const host=useRef<HTMLDivElement>(null);
  const [visible,setVisible]=useState(false);
  const src=officialEmbed(video);
  useEffect(()=>{
    if(!host.current)return;
    if(!("IntersectionObserver" in window)){setVisible(true);return;}
    const observer=new IntersectionObserver(([entry])=>setVisible(entry.isIntersecting),{rootMargin:"150px"});
    observer.observe(host.current);return()=>observer.disconnect();
  },[]);
  if(!src)return null;
  return <div ref={host} className="inline-video-player" aria-label={`Плеер: ${video.title}`}>
    {visible?<EmbeddedVideo video={video} src={src}/>:<div className="inline-video-loading">Видеоплеер загрузится при просмотре карточки</div>}
  </div>;
}
