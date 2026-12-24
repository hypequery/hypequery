import type { AnyContract } from "@/lib/contracts";
import { requestJson } from "@/lib/client/fetch";
import type { listPublishedVersions } from "../versions";

export type PublishedVersion = Awaited<
  ReturnType<typeof listPublishedVersions>
>["versions"][number];

/** One release as it was published: its details and its contract. */
export type PublishedSnapshot = {
  readonly version: PublishedVersion;
  readonly contract: AnyContract;
};

export const VERSION_LOAD_FAILED = "Could not load this version.";

export const readPublishedSnapshot = (label: string, signal: AbortSignal) =>
  requestJson<PublishedSnapshot>(
    `/api/deployments/versions/${encodeURIComponent(label)}`,
    { signal },
    { fallback: VERSION_LOAD_FAILED },
  );
