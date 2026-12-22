import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";

import { DeploymentIntakeError } from "@hypequery/deployment";
import {
  prepareProtocolDeploymentBundleManifest,
  prepareProtocolDeploymentContractAnyVersion,
  type ProtocolBusinessContext,
  type ProtocolDeploymentContractAnyVersion,
  type ProtocolDeploymentReleaseTarget,
} from "@hypequery/protocol";
import { and, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { deploymentBundles, deploymentDrafts, deploymentReleases, projects } from "@/db/schema";
import { mcpResourceIdentifier } from "@/lib/endpoints/protected-resource";
import { projectProtocolTarget } from "@/lib/projects/protocol-target";
import { LOWERCASE_UUID } from "@/lib/id-patterns";
import { SLUG_PATTERN } from "@/lib/organizations/slug";
import { persistRelease, type StoreAndActivateReleaseInput } from "./release-store";
import { readBundleBusinessContext } from "./active-contract";

export const DRAFT_NAME_HEADER = "x-hypequery-draft-name";

export type DraftSubmission = {
  readonly name: string;
  /** Filled in by the store once the draft row exists, for the response rewrite. */
  result?: { readonly project: string; readonly draftId: string; readonly name: string };
};

/**
 * Entry id → the draft ledger entry as the draft reads it (stale where its
 * proof no longer matches), frozen with the release a promotion publishes.
 * Supplied by the promoter: the ledger lives above the control plane.
 */
export type DraftLedgerStatusReader = (
  projectId: string,
  draftId: string,
) => Promise<Readonly<Record<string, unknown>>>;

const draftPromotion = new AsyncLocalStorage<{
  draftId: string;
  baseRevision: string | null;
  archiveWorkingRevision?: number;
  expectedWorkingRevision?: number;
  expectedWorkingSchema?: DiscoveredSchema;
  /** The user agreed a code draft replaces a model built in the app (0020 §5). */
  takeOwnership?: boolean;
  readLedgerStatus: DraftLedgerStatusReader;
}>();
export function withDraftPromotion<T>(
  promotion: {
    draftId: string;
    baseRevision: string | null;
    archiveWorkingRevision?: number;
    expectedWorkingRevision?: number;
    expectedWorkingSchema?: DiscoveredSchema;
    takeOwnership?: boolean;
    readLedgerStatus: DraftLedgerStatusReader;
  },
  callback: () => T,
) {
  return draftPromotion.run(promotion, callback);
}
export function currentDraftPromotion() {
  return draftPromotion.getStore();
}

const draftSubmission = new AsyncLocalStorage<DraftSubmission>();

/** Throws on a malformed draft name. */
export function validateDraftName(value: string): string {
  if (value.length > 64 || !SLUG_PATTERN.test(value)) {
    throw new DeploymentIntakeError(
      "HQ_INTAKE_BAD_REQUEST",
      "The draft name must be lowercase letters, digits and hyphens, at most 64 characters.",
    );
  }
  return value;
}

/** Null when the request is a plain deploy; throws on a malformed name. */
export function parseDraftName(request: Request): string | null {
  const value = request.headers.get(DRAFT_NAME_HEADER);
  return value === null ? null : validateDraftName(value);
}

export function withDraftSubmission<T>(submission: DraftSubmission, callback: () => T) {
  return draftSubmission.run(submission, callback);
}

export function currentDraftSubmission(): DraftSubmission | undefined {
  return draftSubmission.getStore();
}

/** Where a draft is served: `{origin}/api/gateway/{project}/draft/{draftId}`. */
export function draftStagingUrl(project: string, draftId: string): string {
  const pathname = `/api/gateway/${encodeURIComponent(project)}/draft/${draftId}`;
  return mcpResourceIdentifier(pathname) ?? pathname;
}

export interface StoreDraftReleaseInput extends StoreAndActivateReleaseInput {
  readonly draftName: string;
  readonly draftId?: string;
  /** Refuse if the working copy changed during validation. Only used with a draft ID. */
  readonly workingRevision?: number;
  /** Create-only: a name that already exists is a conflict instead of an update. */
  readonly createOnly?: boolean;
}

function draftConflict(
  existing: { name: string; source: "code" | "chat"; projectId: string },
  source: "code" | "chat",
  projectId: string,
) {
  if (existing.source !== source) {
    return new DeploymentIntakeError(
      "HQ_INTAKE_CONFLICT",
      `Draft ${existing.name} was created in ${existing.source === "chat" ? "the chat" : "code"} and cannot be overwritten from ${source === "chat" ? "the chat" : "a code deploy"}.`,
    );
  }
  if (existing.projectId !== projectId) {
    return new DeploymentIntakeError(
      "HQ_INTAKE_CONFLICT",
      `Draft ${existing.name} belongs to another project.`,
    );
  }
  return undefined;
}

function nameTaken(name: string) {
  return new DeploymentIntakeError("HQ_INTAKE_CONFLICT", `Draft ${name} already exists.`);
}

/**
 * Stores a verified release and points the named draft at it. Unlike a deploy
 * this never activates anything and records no operation: a draft is served on
 * its staging URL until it is promoted.
 */
export async function storeDraftRelease(
  input: StoreDraftReleaseInput,
): Promise<"accepted" | "already-exists"> {
  const { access, draftName, source } = input;
  const project = (
    await db
      .select({ baseRevision: projects.currentRevision })
      .from(projects)
      .where(eq(projects.id, access.projectId))
      .limit(1)
  )[0];
  if (!project) throw new Error("Authorized deployment target no longer exists.");

  const findDraft = async () =>
    (
      await db
        .select()
        .from(deploymentDrafts)
        .where(
          and(
            eq(deploymentDrafts.projectId, access.projectId),
            input.draftId
              ? eq(deploymentDrafts.id, input.draftId)
              : eq(deploymentDrafts.name, draftName),
          ),
        )
        .limit(1)
    )[0];

  // Refuse before storing anything, so a rejected save leaves no release behind.
  const existing = await findDraft();
  if (input.draftId && !existing)
    throw new DeploymentIntakeError(
      "HQ_INTAKE_CONFLICT",
      "The draft was deleted. Reload before saving.",
    );
  if (existing?.archivedAt)
    throw new DeploymentIntakeError(
      "HQ_INTAKE_CONFLICT",
      "Reopen this archived draft before saving it.",
    );
  const early = existing && draftConflict(existing, source, access.projectId);
  if (early) throw early;
  if (existing && input.createOnly) throw nameTaken(draftName);

  const draftId = existing?.id ?? randomUUID();
  const result = await persistRelease({ ...input, draftId });
  const insert = db.insert(deploymentDrafts).values({
    id: draftId,
    projectId: access.projectId,
    name: draftName,
    source,
    baseRevision: project.baseRevision,
    latestReleaseIdentity: input.releaseIdentity,
    createdByUserId: input.principal.userId,
  });
  const saved = input.draftId
    ? await db
        .update(deploymentDrafts)
        .set({ latestReleaseIdentity: input.releaseIdentity, updatedAt: new Date() })
        .where(
          and(
            eq(deploymentDrafts.id, input.draftId),
            isNull(deploymentDrafts.archivedAt),
            eq(deploymentDrafts.projectId, access.projectId),
            eq(deploymentDrafts.source, source),
            input.workingRevision === undefined
              ? undefined
              : sql`EXISTS (SELECT 1 FROM semantic_draft s WHERE s.deployment_draft_id = ${input.draftId} AND s.project_id = ${access.projectId} AND s.revision = ${input.workingRevision} AND s.archived_at IS NULL)`,
          ),
        )
        .returning({ id: deploymentDrafts.id, name: deploymentDrafts.name })
    : await (
        input.createOnly
          ? insert.onConflictDoNothing()
          : insert.onConflictDoUpdate({
              target: [deploymentDrafts.projectId, deploymentDrafts.name],
              set: { latestReleaseIdentity: input.releaseIdentity, updatedAt: new Date() },
              setWhere: and(
                isNull(deploymentDrafts.archivedAt),
                eq(deploymentDrafts.source, source),
              ),
            })
      ).returning({ id: deploymentDrafts.id, name: deploymentDrafts.name });
  const draft = saved[0];
  if (!draft) {
    if (input.createOnly) throw nameTaken(draftName);
    // Lost a race with a writer of a different source or project.
    const raced = await findDraft();
    throw (
      (raced && draftConflict(raced, source, access.projectId)) ??
      new DeploymentIntakeError(
        "HQ_INTAKE_CONFLICT",
        "The draft changed or was deleted. Reload before saving.",
      )
    );
  }
  const submission = currentDraftSubmission();
  if (submission)
    submission.result = {
      project: input.release.target.project,
      draftId: draft.id,
      name: draft.name,
    };
  console.info("Draft saved", {
    draftId: draft.id,
    releaseIdentity: input.releaseIdentity,
    source,
  });
  return result;
}

export interface DraftDeploymentContract {
  readonly deployment: ProtocolDeploymentContractAnyVersion;
  readonly releaseIdentity: string;
  /** The draft release's business context, as `ActiveDeploymentContract` carries the live one's. */
  readonly businessContext?: ProtocolBusinessContext;
  /** A draft has no activation: its release identity is the pin the executor receives. */
  readonly activationRevision: string;
  readonly draftId: string;
  readonly draftName: string;
  readonly source: "code" | "chat";
  /** The draft's project target, whose credentials, grants and tenant rules apply. */
  readonly target: ProtocolDeploymentReleaseTarget;
  readonly projectId: string;
}

/**
 * The contract a draft currently serves, a sibling of
 * `readActiveDeploymentContract` with the same content-address checks.
 * Undefined for a malformed id, an unknown draft, or one in another project.
 */
export async function readDraftDeploymentContract(
  project: string,
  draftId: string,
): Promise<DraftDeploymentContract | undefined> {
  if (!LOWERCASE_UUID.test(draftId)) return undefined;
  const rows = await db
    .select({
      draftName: deploymentDrafts.name,
      source: deploymentDrafts.source,
      projectId: projects.id,
      releaseIdentity: deploymentReleases.identity,
      bundleIdentity: deploymentBundles.identity,
      manifest: deploymentBundles.manifest,
      contract: deploymentBundles.contract,
    })
    .from(deploymentDrafts)
    .innerJoin(projects, eq(deploymentDrafts.projectId, projects.id))
    .innerJoin(
      deploymentReleases,
      and(
        eq(deploymentReleases.identity, deploymentDrafts.latestReleaseIdentity),
        eq(deploymentReleases.projectId, projects.id),
      ),
    )
    .innerJoin(deploymentBundles, eq(deploymentBundles.identity, deploymentReleases.bundleIdentity))
    .where(
      and(
        eq(deploymentDrafts.id, draftId),
        isNull(deploymentDrafts.archivedAt),
        eq(projects.protocolName, project),
      ),
    )
    .limit(1);

  const row = rows[0];
  if (!row) return undefined;

  const manifest = prepareProtocolDeploymentBundleManifest(row.manifest);
  if (manifest.identity !== row.bundleIdentity) return undefined;
  const contract = prepareProtocolDeploymentContractAnyVersion(row.contract);
  if (contract.identity !== manifest.manifest.deployment.identity) return undefined;
  const businessContext = await readBundleBusinessContext(row.bundleIdentity, manifest.manifest);

  return Object.freeze({
    deployment: contract.contract,
    ...(businessContext ? { businessContext } : {}),
    releaseIdentity: row.releaseIdentity,
    activationRevision: row.releaseIdentity,
    draftId,
    draftName: row.draftName,
    source: row.source,
    target: projectProtocolTarget(project),
    projectId: row.projectId,
  });
}
