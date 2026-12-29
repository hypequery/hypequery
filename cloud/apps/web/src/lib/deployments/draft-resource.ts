import { isUniqueViolation } from "@/db/errors";
import { isDraftBehind } from "./draft-status";
import { DeploymentIntakeError } from "@hypequery/deployment";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { deploymentDrafts, projects } from "@/db/schema";
import { NEEDS_EVERY_DATASET, seesEveryDataset } from "@/lib/dataset-access/member";
import { can } from "@/lib/organizations/capabilities";
import { getOrganizationRequestContext } from "@/lib/organizations/request-context";
import { isSameOriginRequest } from "@/lib/http/same-origin";
import type { ProvisionedDeploymentTarget } from "@/lib/projects/provisioning";
import { projectProtocolTarget } from "@/lib/projects/protocol-target";
import { draftErrorResponse, json } from "@/lib/semantic-draft/request";
import { draftIdentityOf } from "@/lib/semantic-draft/publish/publish";
import { staticGates } from "@/lib/semantic-draft/checks/gates";
import type { SemanticDraft } from "@/lib/semantic-draft/draft/draft-record";

export type DraftParams = { params: Promise<{ draftId: string }> };

/** Resolve the resource's own target, scoped to the caller's organization. */
export async function authorizeDraftResource(request: Request, draftId: string, mutation: boolean) {
  if (
    !isSameOriginRequest(request) &&
    (mutation || request.headers.get("sec-fetch-site") !== "same-origin")
  )
    return { response: json({ error: "Invalid request origin." }, 403) } as const;
  const context = await getOrganizationRequestContext(request);
  if (!context) return { response: json({ error: "Sign in to manage drafts." }, 401) } as const;
  if (!can(context.membership.role, "deployment:publish"))
    return { response: json({ error: "Your role cannot manage drafts." }, 403) } as const;
  const resource = await loadDraftResource(context.organization.id, draftId);
  if (!resource) return { response: json({ error: "Draft not found." }, 404) } as const;
  const userId = context.session.user.id;
  // Before anything of the draft is read: it can't be narrowed to a member (`lib/dataset-access`).
  if (!(await seesEveryDataset(resource.target.project.id, userId)))
    return { response: json({ error: NEEDS_EVERY_DATASET }, 403) } as const;
  return { context, ...resource, userId } as const;
}

/**
 * Whether every dataset of the draft's project is open to the member, for
 * routes that act on a draft without loading it. True when there is no such
 * draft here: the route says so itself.
 */
export async function seesDraftDatasets(organizationId: string, draftId: string, userId: string) {
  const resource = await loadDraftResource(organizationId, draftId);
  return !resource || seesEveryDataset(resource.target.project.id, userId);
}

/**
 * A draft with its own target, scoped to an organisation, for callers that
 * have already authorized the member (the routes above and the operation
 * registry). Null when there is no such draft there.
 */
export async function loadDraftResource(organizationId: string, draftId: string) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(draftId)) return null;
  const row = (
    await db
      .select({ draft: deploymentDrafts, project: projects })
      .from(deploymentDrafts)
      .innerJoin(projects, eq(projects.id, deploymentDrafts.projectId))
      .where(and(eq(deploymentDrafts.id, draftId), eq(projects.organizationId, organizationId)))
      .limit(1)
  )[0];
  if (!row) return null;
  const target: ProvisionedDeploymentTarget = {
    project: {
      id: row.project.id,
      name: row.project.name,
      slug: row.project.slug,
      protocolName: row.project.protocolName,
      endpointSlug: row.project.endpointSlug,
      currentRevision: row.project.currentRevision,
    },
    target: projectProtocolTarget(row.project.protocolName),
  };
  return {
    target,
    named: row.draft,
    draftId,
    publishedVersionCounter: row.project.publishedVersionCounter,
  } as const;
}

export function workingDraftView(
  draft: SemanticDraft,
  named: typeof deploymentDrafts.$inferSelect,
  target: ProvisionedDeploymentTarget,
) {
  return {
    id: draft.deploymentDraftId,
    name: draft.name,
    source: named.source,
    projectId: target.project.id,
    baseRevision: named.baseRevision,
    currentRevision: target.project.currentRevision,
    stale: isDraftBehind(named.baseRevision, target.project.currentRevision),
    latestReleaseIdentity: named.latestReleaseIdentity,
    createdByUserId: draft.createdByUserId,
    revision: draft.revision,
    updatedAt: draft.updatedAt.toISOString(),
    archived: draft.archived,
    contract: draft.contract,
    businessProfile: draft.businessProfile,
    draftIdentity: draftIdentityOf(draft.contract),
    gates: staticGates(draft.contract, draft.schema),
  };
}

export function draftResourceError(error: unknown, action: string) {
  if (error instanceof DeploymentIntakeError)
    return json({ error: error.message }, error.code === "HQ_INTAKE_CONFLICT" ? 409 : 400);
  if (isUniqueViolation(error))
    return json({ error: "A draft with that name already exists." }, 409);
  return draftErrorResponse(error, action);
}
