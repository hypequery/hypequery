import { releaseDateFormatter } from "@/lib/deployments/release-summary";
import type { PublishedVersion } from "./version-history";

/** A release is named by its short hash; its `label` only addresses it in URLs. */
export const shortId = (version: PublishedVersion) => version.releaseIdentity.slice(0, 8);
export const publishedOn = (version: PublishedVersion) =>
  releaseDateFormatter.format(new Date(version.publishedAt));
