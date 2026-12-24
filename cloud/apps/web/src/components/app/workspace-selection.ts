export type WorkspaceDraftOption = {
  id: string;
  name: string;
  source: "code" | "chat";
  stale?: boolean;
  latestReleaseIdentity?: string | null;
  currentRevision?: string | null;
  baseRevision?: string | null;
  status?: "live" | "ready" | "unsaved";
  updatedAt?: string;
  wasActive?: boolean;
};
/** A draft's Review & publish pages, which sit under the Data Model. */
export const isDraftReviewPath = (pathname: string) =>
  pathname === "/datasets/review" || pathname === "/datasets/update";
export function draftWorkspaceHref(
  draft: Pick<WorkspaceDraftOption, "id" | "source">,
  pathname?: string,
) {
  const path =
    pathname && isDraftReviewPath(pathname)
      ? pathname
      : pathname === "/datasets" || draft.source === "code"
        ? "/datasets"
        : "/chat";
  return `${path}?draft=${encodeURIComponent(draft.id)}`;
}
/** A draft's Review & publish page. */
export function draftReviewHref(draftId: string) {
  return `/datasets/review?draft=${encodeURIComponent(draftId)}`;
}
/** The same page opened from the draft's chat, which its breadcrumb then leads back to. */
export const draftReviewFromChatHref = (draftId: string) => `${draftReviewHref(draftId)}&from=chat`;
/** Pages about one of a project's own records, and the list each belongs to. */
const RECORD_PAGES: readonly (readonly [record: RegExp, list: string])[] = [
  [/^\/dashboards\/./, "/dashboards"],
  [/^\/deployments\/versions\/./, "/deployments"],
  // Named pages (setup, limits…) sit beside a customer's own, whose segment is its UUID.
  [/^\/settings\/customers\/[0-9a-f]{8}-[0-9a-f-]{27}(\/|$)/i, "/settings/customers"],
];

/**
 * Where to land after changing project: the same page, unless it is about the
 * project being left. Query strings (release, API, file and draft) are dropped.
 */
export function targetSwitchHref(pathname: string) {
  // A setup step belongs to the project being set up; the other project opens normally.
  if (/^\/(chat|onboarding)(\/|$)/.test(pathname) || isDraftReviewPath(pathname))
    return "/datasets";
  return RECORD_PAGES.find(([record]) => record.test(pathname))?.[1] ?? pathname;
}
/**
 * Carry workspace selection through navigation without losing page filters.
 * Dashboards always show Production, so they drop it. Deployments show
 * Production too, but keep it: a visit to Releases shouldn't end the draft.
 */
export function workspaceNavigationHref(href: string, draftId?: string | null) {
  const url = new URL(href, "http://workspace.local");
  const productionOnly = /^\/dashboards(\/|$)/.test(url.pathname);
  if (!productionOnly && draftId !== null && draftId !== undefined)
    url.searchParams.set("draft", draftId);
  else url.searchParams.delete("draft");
  return `${url.pathname}${url.search}${url.hash}`;
}
