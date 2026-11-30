"use client";
import { createContext,useContext,useEffect,useState,type ReactNode } from "react";
import { defaultMetricThresholds,metricThresholdsSchema,type MetricThresholds } from "@/lib/metric-highlights";
const Context=createContext<{thresholds:MetricThresholds;update:(key:keyof MetricThresholds,value:string)=>void}>({thresholds:defaultMetricThresholds,update:()=>{}});
export function MetricHighlightProvider({scope,children}:{scope:string;children:ReactNode}){
  const [thresholds,setThresholds]=useState(defaultMetricThresholds);
  const key=`kadr.metric-highlights.${scope}`;
  useEffect(()=>{
    try{const parsed=metricThresholdsSchema.safeParse(JSON.parse(localStorage.getItem(key)??"null"));setThresholds(parsed.success?parsed.data:defaultMetricThresholds);}
    catch{setThresholds(defaultMetricThresholds);}
  },[key]);
  function update(field:keyof MetricThresholds,raw:string){
    const value=raw===""?null:Number(raw);
    if(value!==null && (!Number.isSafeInteger(value)||value<1))return;
    const next={...thresholds,[field]:value};setThresholds(next);
    try{localStorage.setItem(key,JSON.stringify(next));}catch{/* Preferences remain in this session. */}
  }
  return <Context.Provider value={{thresholds,update}}>{children}</Context.Provider>;
}
export function useMetricHighlights(){return useContext(Context);}
export function MetricHighlightSettings(){
  const {thresholds,update}=useMetricHighlights();
  return <details className="metric-highlight-settings"><summary>Цветовые пороги метрик</summary>
    <div className="metric-highlight-fields">{Object.entries({views:"Просмотры",likes:"Лайки",comments:"Комментарии"}).map(([field,label])=>
      <label key={field}>{label}<input aria-label={`Подсветка: ${label.toLowerCase()}`} type="number" min="1" step="1"
        value={thresholds[field as keyof MetricThresholds]??""} onChange={(event)=>update(field as keyof MetricThresholds,event.target.value)}/></label>)}</div>
    <p><span className="metric-high">Зелёный — от порога</span> · <span className="metric-medium">Жёлтый — от половины порога</span>. Пустое поле отключает подсветку. Сбор и фильтры не меняются.</p>
  </details>;
}
