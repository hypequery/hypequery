import type { GatewayCacheStatus } from "@/lib/request-logs/model";

export const dateFormatter = new Intl.DateTimeFormat("en-GB", {
  day: "2-digit",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  timeZone: "UTC",
});

export const detailDateFormatter = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "medium",
  timeStyle: "long",
  timeZone: "UTC",
});

export function formatDuration(value: number | null) {
  if (value === null) return "—";
  return value < 1_000 ? `${value} ms` : `${(value / 1_000).toFixed(2)} s`;
}

export function formatBytes(value: number | null) {
  if (value === null) return "—";
  if (value < 1_024) return `${value} B`;
  return `${(value / 1_024).toFixed(1)} KB`;
}

export function formatTokens(value: number) {
  return value < 1_000 ? String(value) : `${(value / 1_000).toFixed(1)}k`;
}

const NO_REQUEST_BODY = "No validated semantic query recorded.";

export function formatRequestBody(value: unknown) {
  if (value == null) return NO_REQUEST_BODY;
  try {
    return JSON.stringify(value, null, 2) ?? NO_REQUEST_BODY;
  } catch {
    return "Request body could not be displayed.";
  }
}

export function formatRequestBodyPreview(value: unknown) {
  return formatRequestBody(value).replace(/\s+/g, " ").trim();
}

export function formatRate(value: number | null) {
  return value === null ? "—" : `${(value * 100).toFixed(1)}%`;
}

export function statusTone(status: number) {
  if (status >= 500) return "bg-destructive/10 text-destructive";
  if (status >= 400) return "bg-amber-500/10 text-amber-700 dark:text-amber-300";
  if (status >= 200) return "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400";
  return "bg-muted text-muted-foreground";
}

export function cacheLabel(status: GatewayCacheStatus) {
  if (status === "hit") return "Hit";
  if (status === "miss") return "Miss";
  if (status === "bypass") return "Bypass";
  return "—";
}
