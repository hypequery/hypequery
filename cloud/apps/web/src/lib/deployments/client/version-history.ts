import type { listPublishedVersions } from "../versions";

export type PublishedHistoryData = Awaited<ReturnType<typeof listPublishedVersions>>;
export type PublishedVersion = PublishedHistoryData["versions"][number];

export async function getVersionJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, { cache: "no-store", signal });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? "Could not load published history.");
  return result as T;
}
