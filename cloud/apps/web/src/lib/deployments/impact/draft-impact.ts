import type {
  ProtocolDeploymentContractAnyVersion,
  ProtocolDeploymentReleaseTarget,
} from "@hypequery/protocol";

import { readPublishedDeploymentContract } from "@/lib/control-plane/active-contract";
import { readVerifiedStoredDeploymentRelease } from "@/lib/control-plane/postgres";
import { diffContracts } from "@/lib/semantic-draft/review/diff";
import { readDraft } from "@/lib/semantic-draft/draft/store";
import {
  datasetsToScan,
  matchBreakingUsage,
  matchChangedUsage,
  type ConsumerUsage,
  type AffectedCaller,
  type BrokenField,
} from "./breaking-usage";
import { readBreakingUsageRows } from "../../request-logs/store";
import { dashboardsBrokenBy, type DashboardBreakage } from "./dashboard-impact";

/** Who's affected looks back over the request-log retention window. */
export const BREAKING_USAGE_WINDOW_MS = 7 * 24 * 60 * 60 * 1_000;

export type DraftBreakingWarning = {
  readonly draftId: string;
  readonly draftName: string;
  readonly fields: readonly BrokenField[];
  readonly callers: readonly AffectedCaller[];
  /** More query shapes than the scan keeps; older callers may be missing. */
  readonly truncated: boolean;
};

type Draft = {
  readonly id: string;
  readonly name: string;
  readonly source: "code" | "chat";
  readonly latestReleaseIdentity: string | null;
};

/** The model Review would publish: the saved release, or a never-saved chat working copy. */
async function draftContract(
  projectId: string,
  draft: Draft,
): Promise<ProtocolDeploymentContractAnyVersion | undefined> {
  if (draft.latestReleaseIdentity) {
    const stored = await readVerifiedStoredDeploymentRelease(draft.latestReleaseIdentity);
    return stored?.projectId === projectId ? stored.bundle.contract : undefined;
  }
  if (draft.source !== "chat") return undefined;
  return (await readDraft(projectId, draft.id))?.contract;
}

/**
 * The breaking-change warning for one draft of this project: its breaking changes
 * against Published and the API keys and MCP clients whose Published
 * requests in the last seven days used them. Undefined when nothing that
 * Published serves would break, or there is no Published yet.
 *
 * The caller resolves `draft` within the viewer's project first (as the
 * shell does), so a draft ID from another project never reaches this.
 */
export async function readDraftBreakingWarning(
  projectId: string,
  target: ProtocolDeploymentReleaseTarget,
  draft: Draft,
  now = new Date(),
): Promise<DraftBreakingWarning | undefined> {
  const [after, published] = await Promise.all([
    draftContract(projectId, draft),
    readPublishedDeploymentContract(target),
  ]);
  if (!after || !published) return undefined;
  const before = published.deployment;
  const diff = diffContracts(before, after);
  if (!diff.breaking) return undefined;
  const { rows, truncated } = await readBreakingUsageRows(projectId, {
    since: new Date(now.getTime() - BREAKING_USAGE_WINDOW_MS),
    datasets: datasetsToScan(diff, before),
  });
  const { fields, callers } = matchBreakingUsage(diff, before, rows);
  return Object.freeze({
    draftId: draft.id,
    draftName: draft.name,
    fields,
    callers,
    truncated,
  });
}

export type DraftConsumerImpact = ConsumerUsage & {
  /** Dashboard tiles the draft would break; absent when they couldn't be read. */
  readonly dashboardBreakage?: DashboardBreakage;
  readonly draftId: string;
  readonly draftName: string;
  readonly model: "saved" | "working";
  readonly releaseIdentity: string | null;
  readonly publishedRevision: string;
  readonly since: string;
  readonly until: string;
  readonly truncated: boolean;
};

/** Aggregate usage only; raw query values and caller secrets never leave the server. */
export async function readDraftConsumerImpact(
  projectId: string,
  target: ProtocolDeploymentReleaseTarget,
  draft: Draft,
  now = new Date(),
  /** The member reviewing: dashboards they can open are named, others only counted. */
  viewerUserId?: string,
): Promise<DraftConsumerImpact | undefined> {
  const [after, published] = await Promise.all([
    draftContract(projectId, draft),
    readPublishedDeploymentContract(target),
  ]);
  if (!after || !published) return undefined;
  const diff = diffContracts(published.deployment, after);
  const since = new Date(now.getTime() - BREAKING_USAGE_WINDOW_MS);
  const { rows, truncated } = await readBreakingUsageRows(projectId, {
    since,
    until: now,
    datasets: datasetsToScan(diff, published.deployment, true),
  });
  // The dashboards it breaks, from their saved tiles rather than recent traffic,
  // so a dashboard nobody opened this week still counts. Best effort, like usage.
  const dashboardBreakage = viewerUserId
    ? await import("@/lib/dashboards/store")
        .then((store) => store.listDashboardDocuments({ projectId, userId: viewerUserId }))
        .then((dashboards) =>
          dashboardsBrokenBy(dashboards, published.deployment, after, viewerUserId),
        )
        .catch(() => undefined)
    : undefined;
  return {
    ...matchChangedUsage(diff, published.deployment, rows),
    ...(dashboardBreakage ? { dashboardBreakage } : {}),
    draftId: draft.id,
    draftName: draft.name,
    model: draft.latestReleaseIdentity ? "saved" : "working",
    releaseIdentity: draft.latestReleaseIdentity,
    publishedRevision: published.activationRevision,
    since: since.toISOString(),
    until: now.toISOString(),
    truncated,
  };
}
