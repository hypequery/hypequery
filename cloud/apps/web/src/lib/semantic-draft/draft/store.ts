import { draftLedgerEntries } from "@/lib/semantic-draft/ledger/ledger-records";
import { randomUUID } from "node:crypto";
import { DeploymentIntakeError } from "@hypequery/deployment";
import type {
  ProtocolBusinessContext,
  ProtocolDeploymentContractAnyVersion,
} from "@hypequery/protocol";
import { and, eq, isNull, sql, type SQL } from "drizzle-orm";
import type { OnboardingEntry } from "@/lib/semantic-draft/ledger/ledger";
import { db } from "@/db";
import { isUniqueViolation } from "@/db/errors";
import { deploymentDrafts } from "@/db/schema";
import { readDraftDeploymentContract, validateDraftName } from "@/lib/control-plane/drafts";
import { claimProjectAuthoringSource } from "@/lib/control-plane/authoring";
import { readPublishedDeploymentContract } from "@/lib/control-plane/active-contract";
import { getStoredClickHouseConnection } from "@/lib/clickhouse/connection-store";
import { discoverSchema, type DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import { toPlainJson } from "@/lib/plain-json";
import type { ProvisionedDeploymentTarget } from "@/lib/projects/provisioning";
import { withEndpointPaths } from "@hypequery/onboard-engine/endpoint-paths";
import type { BusinessProfile } from "./business-profile";
import { protocolContextToBusinessProfile } from "./business-context";
import { EMPTY_CONTRACT } from "../contract/draft-contract";
import { upgradeContract2To3 } from "@/lib/contracts";
import {
  SemanticDraftConflictError,
  SemanticDraftConnectionError,
  SemanticDraftNotFoundError,
  SemanticDraftReadOnlyError,
  ledgerInsert,
  readDraft,
  readManagedBy,
  writeWorkingCopy,
  type SemanticDraft,
} from "./draft-record";
import { MAX_NAME_ATTEMPTS, generatedDraftName } from "./draft-names";
import { queryClickHouse } from "@/lib/clickhouse/test-connection";
import {
  measureConfirmationFingerprint,
  type MeasureConfirmation,
} from "../checks/measure-confirmations";
export { resetDataModel } from "./reset-data-model";

export * from "./draft-record";
export { generatedDraftName } from "./draft-names";
export * from "./draft-evidence-store";

async function discover(target: ProvisionedDeploymentTarget) {
  const creds = await getStoredClickHouseConnection(target.target);
  if (!creds) throw new SemanticDraftConnectionError();
  return discoverSchema(creds, queryClickHouse);
}

/**
 * Measure confirmations from the draft behind a published revision, kept only where their
 * fingerprint (the measure, its dataset, joins and table structure) still matches in the
 * new draft. A draft started from Production used to start with none, so measures an Admin
 * had confirmed showed as unverified again after any edit.
 */
async function carriedConfirmations(
  projectId: string,
  revision: string | null | undefined,
  contract: ProtocolDeploymentContractAnyVersion,
  schema: DiscoveredSchema,
): Promise<MeasureConfirmation[]> {
  if (!revision) return [];
  const rows = await db.execute<{ confirmations: MeasureConfirmation[] | null }>(sql`
    SELECT d.schema_json -> 'measureConfirmations' AS confirmations
    FROM deployment_activation a
    JOIN deployment_release r ON r.identity = a.release_identity
    JOIN semantic_draft d ON d.deployment_draft_id = r.draft_id AND d.project_id = a.project_id
    WHERE a.project_id = ${projectId} AND a.revision = ${revision}
    LIMIT 1
  `);
  const stored = rows.rows[0]?.confirmations;
  if (!Array.isArray(stored)) return [];
  return stored.filter(
    (item) =>
      measureConfirmationFingerprint(contract, schema, item.dataset, item.measure) ===
      item.fingerprint,
  );
}

async function claimChat(projectId: string) {
  try {
    await claimProjectAuthoringSource(projectId, "chat", { preparing: true });
  } catch (error) {
    if (error instanceof DeploymentIntakeError) throw new SemanticDraftReadOnlyError();
    throw error;
  }
}

/**
 * The profile a new working copy starts with, as SQL: the business context of
 * the release it is copied from, so the draft edits exactly what was
 * published (by the app or by `hypequery deploy`). A release without context
 * (one published before releases carried it, or a code deploy without it)
 * gives an empty profile. Other drafts' profiles are never copied: they are
 * unpublished edits (decision 0014).
 */
const startingProfile = (context: ProtocolBusinessContext | undefined) =>
  sql`${JSON.stringify(toPlainJson(context ? protocolContextToBusinessProfile(context) : {}))}::jsonb`;

/**
 * A new working copy from the one deployment_draft row in `row.from`: the
 * model it starts from, the discovered schema, its starting business profile
 * and its ledger entry ids. The caller's CTE inserts the entries themselves.
 */
const insertWorkingCopy = (
  row: { readonly id: SQL; readonly projectId: SQL; readonly createdBy: SQL; readonly from: SQL },
  values: {
    readonly userId: string;
    readonly contract: ProtocolDeploymentContractAnyVersion;
    /** The business context of the release the copy starts from, if it has one. */
    readonly businessContext?: ProtocolBusinessContext;
    readonly schema: DiscoveredSchema;
    readonly entries: readonly OnboardingEntry[];
  },
) => sql`INSERT INTO semantic_draft (deployment_draft_id, project_id, contract_json, schema_json, business_profile_json, created_by_user_id, updated_by_user_id, onboarding_entry_ids_json)
    SELECT ${row.id}, ${row.projectId}, ${JSON.stringify(toPlainJson(upgradeContract2To3(values.contract)))}::jsonb, ${JSON.stringify(values.schema)}::jsonb, ${startingProfile(values.businessContext)}, ${row.createdBy}, ${values.userId}, ${JSON.stringify(values.entries.map((entry) => entry.id))}::jsonb
    FROM ${row.from}`;

/** Copy the current or an explicitly selected published revision into an unsaved draft. */
export async function createWorkingDraft(
  target: ProvisionedDeploymentTarget,
  userId: string,
  /** auto: the implicit working copy loadOrCreateDraft makes; concurrent callers share one. */
  options: { name?: string; fromRevision?: string; auto?: boolean } = {},
): Promise<SemanticDraft> {
  const projectId = target.project.id;
  if ((await readManagedBy(projectId)) === "code") throw new SemanticDraftReadOnlyError();
  const draftId = randomUUID();
  const chosen = options.name === undefined ? undefined : validateDraftName(options.name);
  const schema = await discover(target);
  const active = await readPublishedDeploymentContract(target.target, options.fromRevision);
  if (options.fromRevision && !active)
    throw new SemanticDraftNotFoundError("Production revision not found for this project.");
  await claimChat(projectId);
  // Confirmations made in the draft that produced this release still stand where the measure
  // and its tables are unchanged, so a new draft doesn't ask for them again.
  const confirmations = active
    ? await carriedConfirmations(projectId, active.activationRevision, active.deployment, schema)
    : [];
  if (confirmations.length) Object.assign(schema, { measureConfirmations: confirmations });
  const entries = draftLedgerEntries(schema, active?.deployment ?? EMPTY_CONTRACT, []);
  const insert = (name: string) =>
    db.execute(sql`
    WITH named AS (
      INSERT INTO deployment_draft (id, project_id, name, source, base_revision, created_by_user_id, auto_created)
      SELECT ${draftId}, id, ${name}, 'chat', ${active?.activationRevision ?? null}, ${userId}, ${Boolean(options.auto)}
      FROM project
      WHERE id = ${projectId} AND (${options.fromRevision !== undefined} OR current_revision IS NOT DISTINCT FROM ${active?.activationRevision ?? null})
        AND (managed_by IS NULL OR managed_by = 'chat')
      ${options.auto ? sql`ON CONFLICT (project_id, created_by_user_id) WHERE auto_created AND archived_at IS NULL DO NOTHING` : sql``}
      RETURNING id
    ), working AS (
    ${insertWorkingCopy({ id: sql`id`, projectId: sql`${projectId}`, createdBy: sql`${userId}`, from: sql`named` }, { userId, contract: active?.deployment ?? EMPTY_CONTRACT, businessContext: active?.businessContext, schema, entries })}
    RETURNING deployment_draft_id, project_id
    ), ledger AS (${ledgerInsert(entries)})
    SELECT deployment_draft_id FROM working
  `);
  let result: Awaited<ReturnType<typeof insert>> | undefined;
  // A chosen name that is taken is the caller's conflict; a generated one is retried.
  for (let attempt = 1; !result; attempt++) {
    try {
      result = await insert(chosen ?? generatedDraftName());
    } catch (error) {
      if (chosen !== undefined || !isUniqueViolation(error) || attempt >= MAX_NAME_ATTEMPTS)
        throw error;
    }
  }
  if (result.rows.length === 0) {
    // A concurrent first load created the working copy; ON CONFLICT waited for it to commit.
    const winner = options.auto ? await readDraft(projectId, undefined, userId) : null;
    if (winner) return winner;
    throw new SemanticDraftConflictError();
  }
  const created = await readDraft(projectId, draftId);
  if (!created) throw new SemanticDraftNotFoundError();
  return created;
}

/** Older saved chat drafts get their own working copy on first selection. */
async function hydrateWorkingDraft(
  target: ProvisionedDeploymentTarget,
  userId: string,
  draftId: string,
): Promise<SemanticDraft> {
  const named = (
    await db
      .select()
      .from(deploymentDrafts)
      .where(
        and(
          eq(deploymentDrafts.id, draftId),
          eq(deploymentDrafts.projectId, target.project.id),
          eq(deploymentDrafts.source, "chat"),
          isNull(deploymentDrafts.archivedAt),
        ),
      )
      .limit(1)
  )[0];
  if (!named) throw new SemanticDraftNotFoundError();
  const snapshot =
    named.latestReleaseIdentity === null
      ? null
      : await readDraftDeploymentContract(target.target.project, draftId);
  if (named.latestReleaseIdentity !== null && !snapshot) throw new SemanticDraftNotFoundError();
  const schema = await discover(target);
  const entries = draftLedgerEntries(schema, snapshot?.deployment ?? EMPTY_CONTRACT, []);
  await claimChat(target.project.id);
  await db.execute(sql`
    WITH locked_named AS MATERIALIZED (
      SELECT * FROM deployment_draft WHERE id = ${draftId}
        AND project_id = ${target.project.id} AND source = 'chat' AND archived_at IS NULL
        AND latest_release_identity IS NOT DISTINCT FROM ${named.latestReleaseIdentity}
      FOR UPDATE
    ), working AS (
    ${insertWorkingCopy({ id: sql`id`, projectId: sql`project_id`, createdBy: sql`created_by_user_id`, from: sql`locked_named` }, { userId, contract: snapshot?.deployment ?? EMPTY_CONTRACT, businessContext: snapshot?.businessContext, schema, entries })}
    ON CONFLICT (deployment_draft_id) DO NOTHING
    RETURNING project_id, deployment_draft_id
    ) ${ledgerInsert(entries)}
  `);
  const working = await readDraft(target.project.id, draftId);
  if (!working) throw new SemanticDraftConflictError();
  return working;
}

/**
 * Explicit selection never falls back to a different draft, even after
 * deletion. Creating or hydrating a working copy claims an unowned project for
 * chat; finding an existing one claims it only when `claim` is left on, so a
 * read (`{ claim: false }`) never changes the project's owner.
 */
export async function loadOrCreateDraft(
  target: ProvisionedDeploymentTarget,
  userId: string,
  draftId?: string,
  options: { readonly claim?: boolean } = {},
): Promise<SemanticDraft> {
  const projectId = target.project.id;
  if ((await readManagedBy(projectId)) === "code") throw new SemanticDraftReadOnlyError();
  const existing = await readDraft(projectId, draftId, draftId ? undefined : userId);
  if (existing) {
    if (options.claim !== false) await claimChat(projectId);
    return existing;
  }
  if (draftId) return hydrateWorkingDraft(target, userId, draftId);
  return createWorkingDraft(target, userId, { auto: true });
}

/**
 * A draft for a caller that only reads (the connector's read-only tools):
 * the member's working copy or the one named, as it is stored.
 * Nothing is created, hydrated or claimed, so the project and its drafts are
 * left exactly as they were; a draft that isn't open yet is not found.
 */
export async function loadDraft(
  target: ProvisionedDeploymentTarget,
  userId: string,
  draftId?: string,
): Promise<SemanticDraft> {
  const projectId = target.project.id;
  if ((await readManagedBy(projectId)) === "code") throw new SemanticDraftReadOnlyError();
  const existing = await readDraft(projectId, draftId, draftId ? undefined : userId);
  if (!existing) {
    throw new SemanticDraftNotFoundError(
      draftId
        ? "That draft isn't open here yet. Open it with drafts_open first."
        : "You have no working draft on this project yet. Open one with drafts_open first.",
    );
  }
  return existing;
}

/**
 * What a draft's unsaved changes are counted against: its last Save, or the
 * published version it was copied from when it has never been saved.
 */
export async function readSavedBaseline(
  target: ProvisionedDeploymentTarget,
  draftId: string,
): Promise<{ contract: ProtocolDeploymentContractAnyVersion; saved: boolean }> {
  const named = (
    await db
      .select({
        latestReleaseIdentity: deploymentDrafts.latestReleaseIdentity,
        baseRevision: deploymentDrafts.baseRevision,
      })
      .from(deploymentDrafts)
      .where(
        and(eq(deploymentDrafts.id, draftId), eq(deploymentDrafts.projectId, target.project.id)),
      )
      .limit(1)
  )[0];
  if (named?.latestReleaseIdentity) {
    const saved = await readDraftDeploymentContract(target.target.project, draftId);
    if (saved) return { contract: withEndpointPaths(saved.deployment), saved: true };
  }
  const base = named?.baseRevision
    ? await readPublishedDeploymentContract(target.target, named.baseRevision)
    : undefined;
  return { contract: withEndpointPaths(base?.deployment ?? EMPTY_CONTRACT), saved: false };
}

/** Starting from live creates another named draft; it never overwrites the previous working copy. */
export const startFromLive = createWorkingDraft;

/**
 * Reads the working copy for a write: a concurrent change since the caller's
 * `expectedRevision` is a conflict before any statement runs.
 */
async function readForWrite(projectId: string, draftId: string, expectedRevision?: number) {
  const draft = await readDraft(projectId, draftId);
  if (!draft || (expectedRevision !== undefined && draft.revision !== expectedRevision))
    throw new SemanticDraftConflictError();
  return draft;
}

/**
 * Compare-and-swap prevents a concurrent editor or tool call from losing
 * changes. The ledger entries derive from the schema read here, so the write
 * also requires that schema unchanged.
 */
export async function saveDraftContract(
  projectId: string,
  contract: ProtocolDeploymentContractAnyVersion,
  userId: string,
  draftId: string,
  expectedRevision?: number,
): Promise<void> {
  const draft = await readForWrite(projectId, draftId, expectedRevision);
  await writeWorkingCopy(draft, {
    set: { contract },
    author: userId,
    guard: { schema: "current" },
  });
}

export async function saveBusinessProfile(
  projectId: string,
  businessProfile: BusinessProfile,
  userId: string,
  draftId: string,
  expectedRevision?: number,
): Promise<void> {
  const draft = await readForWrite(projectId, draftId, expectedRevision);
  await writeWorkingCopy(draft, {
    set: { businessProfile },
    author: userId,
    guard: { schema: "current" },
  });
}

/**
 * After the connection changes, re-read the schema of chat drafts that hold no
 * datasets yet, so setup offers the new database's tables instead of the old
 * ones. Drafts with a model keep their schema until the member rescans. Best
 * effort: a draft that can't be rescanned keeps its schema.
 */
export async function refreshUndraftedSchemas(
  target: ProvisionedDeploymentTarget,
  userId: string,
): Promise<number> {
  const drafts = await db.execute<{ id: string }>(sql`
    SELECT s.deployment_draft_id AS id FROM semantic_draft s
    JOIN deployment_draft d ON d.id = s.deployment_draft_id
    WHERE s.project_id = ${target.project.id} AND d.source = 'chat'
      AND d.archived_at IS NULL AND s.archived_at IS NULL
      AND jsonb_array_length(COALESCE(s.contract_json->'datasets', '[]'::jsonb)) = 0
  `);
  let refreshed = 0;
  for (const { id } of drafts.rows) {
    try {
      await rescanSchema(target, userId, id);
      refreshed++;
    } catch {
      // Left as it was; Rescan in the workspace retries.
    }
  }
  return refreshed;
}

/** Re-reads the ClickHouse schema; the contract is untouched and re-gated by the caller. */
export async function rescanSchema(
  target: ProvisionedDeploymentTarget,
  userId: string,
  draftId: string,
): Promise<DiscoveredSchema> {
  const schema = await discover(target);
  const draft = await readDraft(target.project.id, draftId);
  if (!draft) throw new SemanticDraftNotFoundError();
  await writeWorkingCopy(draft, { set: { schema }, author: userId, guard: { schema: "current" } });
  return schema;
}
