"use client";

import { useState } from "react";
import { uploadVideoCover } from "@/app/actions";

export function UploadVideoCover({ id, onSaved }: {id:string; onSaved:(url:string)=>void}) {
  const [busy,setBusy] = useState(false);
  const [message,setMessage] = useState("");
  async function upload(file?:File) {
    if (!file) return;
    if (!['image/jpeg','image/png','image/webp'].includes(file.type) || file.size>20*1024*1024) {
      setMessage("Выберите изображение JPEG, PNG или WebP до 20 МБ."); return;
    }
    setBusy(true); setMessage("");
    try {
      const bitmap = await createImageBitmap(file);
      try {
        const canvas = document.createElement("canvas");
        const scale = Math.min(1,400/Math.max(bitmap.width,bitmap.height));
        canvas.width=Math.max(1,Math.round(bitmap.width*scale)); canvas.height=Math.max(1,Math.round(bitmap.height*scale));
        const context=canvas.getContext("2d");
        if (!context) throw new Error("Canvas unavailable");
        context.fillStyle="#fff"; context.fillRect(0,0,canvas.width,canvas.height);
        context.drawImage(bitmap,0,0,canvas.width,canvas.height);
        const blob = await new Promise<Blob>((resolve,reject) => canvas.toBlob((value)=>value?resolve(value):reject(new Error("Encoding failed")),"image/jpeg",0.8));
        const form=new FormData(); form.set("id",id); form.set("cover",blob,"cover.jpg");
        const result=await uploadVideoCover(form);
        if ("error" in result) setMessage(result.error);
        else { onSaved(result.data.coverUrl); setMessage("Обложка сохранена для всей команды."); }
      } finally { bitmap.close(); }
    } catch { setMessage("Не удалось обработать обложку. Попробуйте другое изображение."); }
    finally { setBusy(false); }
  }
  return <div className="cover-upload"><label>{busy?"Сохраняем обложку…":"Загрузить или заменить обложку"}
    <input type="file" accept="image/jpeg,image/png,image/webp" disabled={busy}
      onChange={(event) => {const file=event.target.files?.[0];event.target.value="";void upload(file);}}/></label>
    {message && <p role="status">{message}</p>}
  </div>;
}
