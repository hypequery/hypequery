import type { DeploymentOverview, DeploymentReleaseSummary } from "./overview";

export const releaseDateFormatter = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "UTC",
  timeZoneName: "short",
});

/** What people call a release: its short identity (no numbered versions, 2026-11-20). */
export function releaseLabel(release: Pick<DeploymentReleaseSummary, "releaseIdentity">) {
  return release.releaseIdentity.slice(0, 8);
}

/** One line for the Releases header: what serves traffic now, and since when. */
export function liveSummary(overview: Pick<DeploymentOverview, "current" | "releases">) {
  if (!overview.current)
    return "Nothing is live yet. Deploy or publish a release to start serving.";
  const live = overview.releases.find(
    (release) => release.releaseIdentity === overview.current!.releaseIdentity,
  );
  const name = live?.version?.draftName;
  const label = live ? releaseLabel(live) : overview.current.releaseIdentity.slice(0, 8);
  const since = releaseDateFormatter.format(new Date(overview.current.activatedAt));
  return `Live: ${label}${name ? ` · ${name}` : ""} · since ${since}`;
}
