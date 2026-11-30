import { z } from "zod";
export const metricThresholdsSchema=z.object({
  views:z.number().int().positive().nullable(), likes:z.number().int().positive().nullable(), comments:z.number().int().positive().nullable(),
});
export type MetricThresholds=z.infer<typeof metricThresholdsSchema>;
export const defaultMetricThresholds:MetricThresholds={views:100_000,likes:10_000,comments:1_000};
export function metricTone(value:number|null|undefined,threshold:number|null) {
  if(value==null || threshold==null) return "metric-neutral";
  return value>=threshold?"metric-high":value>=threshold/2?"metric-medium":"metric-low";
}
