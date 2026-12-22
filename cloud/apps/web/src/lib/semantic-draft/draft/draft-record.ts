import type { OnboardingEntry } from "@/lib/semantic-draft/ledger/ledger";
import type { SetupAnswers } from "../setup/setup-answers";
import type { OnboardingResolution } from "@/lib/semantic-draft/issues/issues";
import { cache } from "react";
import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import { upgradeContract2To3, type AnyContract } from "@/lib/contracts";
import { and, desc, eq, isNull, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { deploymentDrafts, projects, semanticDrafts } from "@/db/schema";
import { type DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import { draftLedgerEntries } from "@/lib/semantic-draft/ledger/ledger-records";
import { toPlainJson } from "@/lib/plain-json";
import { withEndpointPaths } from "@hypequery/onboard-engine/endpoint-paths";
import type { BusinessProfile } from "./business-profile";
import { SemanticDraftConflictError } from "./draft-errors";
export * from "./draft-errors";

export type ManagedBy = "chat" | "code" | null;

export type SemanticDraft = {
  readonly projectId: string;
  readonly name: string;
  /**
   * The working copy. `readDraft` returns it in the contract 3 shape drafts
   * are edited in, whatever version it was stored as: a draft is app-owned
   * and unsigned, so it is upgraded on load and on save
   * (`upgradeContract2To3`). Typed as either version so callers that build a
   * draft by hand can pass a contract 2; read it through `@/lib/contracts`.
   */
  readonly contract: AnyContract;
  /** Raw persisted value for exact CAS of legacy contracts with virtual endpoint normalization. */
  readonly storedContract?: ProtocolDeploymentContractAnyVersion;
  readonly schema: DiscoveredSchema;
  readonly businessProfile: BusinessProfile;
  readonly setupAnswers?: SetupAnswers | null;
  readonly onboardingResolutions?: readonly OnboardingResolution[];
  readonly archived: boolean;
  readonly deploymentDraftId: string;
  readonly createdByUserId: string;
  readonly revision: number;
  readonly updatedAt: Date;
};

export const readManagedBy = cache(async (projectId: string): Promise<ManagedBy> => {
  const rows = await db
    .select({ managedBy: projects.managedBy })
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);
  return rows[0]?.managedBy ?? null;
});

/**
 * The named draft's working copy; without `draftId`, the newest open one
 * (optionally the creator's). An implicit load never returns an archived
 * draft, so after a publish archives the working copy a new one is made.
 */
export async function readDraft(
  projectId: string,
  draftId?: string,
  creatorId?: string,
): Promise<SemanticDraft | null> {
  const rows = await db
    .select({ working: semanticDrafts, name: deploymentDrafts.name })
    .from(semanticDrafts)
    .innerJoin(
      deploymentDrafts,
      and(
        eq(deploymentDrafts.id, semanticDrafts.deploymentDraftId),
        eq(deploymentDrafts.projectId, semanticDrafts.projectId),
      ),
    )
    .where(
      and(
        eq(semanticDrafts.projectId, projectId),
        eq(deploymentDrafts.source, "chat"),
        draftId ? eq(semanticDrafts.deploymentDraftId, draftId) : undefined,
        draftId ? undefined : isNull(semanticDrafts.archivedAt),
        draftId ? undefined : isNull(deploymentDrafts.archivedAt),
        creatorId ? eq(semanticDrafts.createdByUserId, creatorId) : undefined,
      ),
    )
    .orderBy(desc(semanticDrafts.updatedAt))
    .limit(1);
  const row = rows[0]?.working;
  if (!row) return null;
  return {
    projectId: row.projectId,
    name: rows[0]!.name,
    contract: upgradeContract2To3(withEndpointPaths(row.contract)),
    storedContract: row.contract,
    schema: row.schema,
    businessProfile: row.businessProfile,
    setupAnswers: row.setupAnswers ?? null,
    onboardingResolutions: row.onboardingResolutions ?? [],
    archived: row.archivedAt !== null,
    deploymentDraftId: row.deploymentDraftId,
    createdByUserId: row.createdByUserId,
    revision: row.revision,
    updatedAt: row.updatedAt,
  };
}

/** Must follow a `working` CAS CTE: evidence and the working copy commit together. */
export function ledgerInsert(entries: readonly OnboardingEntry[]) {
  return sql`INSERT INTO onboarding_entry (project_id, draft_id, id, entry_json)
    SELECT w.project_id, w.deployment_draft_id, entry->>'id', entry
    FROM working w CROSS JOIN jsonb_array_elements(${JSON.stringify(entries)}::jsonb) entry
    ON CONFLICT DO NOTHING`;
}

/** Writes only while the draft is live and the project is not code-managed. */
export function writable(projectId: string, draftId: string, expectedRevision?: number) {
  return and(
    eq(semanticDrafts.projectId, projectId),
    eq(semanticDrafts.deploymentDraftId, draftId),
    expectedRevision === undefined ? undefined : eq(semanticDrafts.revision, expectedRevision),
    isNull(semanticDrafts.archivedAt),
    sql`EXISTS (SELECT 1 FROM deployment_draft d WHERE d.id = ${draftId} AND d.archived_at IS NULL)`,
    sql`NOT EXISTS (SELECT 1 FROM project p WHERE p.id = ${projectId} AND p.managed_by = 'code')`,
  );
}

/** Working-copy columns a write replaces; the rest keep what `draft` read. */
export type WorkingCopyChange = {
  readonly contract?: ProtocolDeploymentContractAnyVersion;
  readonly schema?: DiscoveredSchema;
  readonly businessProfile?: BusinessProfile;
  readonly setupAnswers?: SetupAnswers;
  readonly resolutions?: readonly OnboardingResolution[];
};

/** What else must be unchanged since `draft` was read, beyond its revision. */
export type WorkingCopyGuard = {
  /** The schema the write was computed from; "current" is the one `draft` read. */
  readonly schema?: DiscoveredSchema | "current";
  /** The stored contract `draft` read. */
  readonly contract?: boolean;
  /** The setup answers `draft` read (none matches none). */
  readonly setupAnswers?: boolean;
  readonly extra?: SQL;
};

const jsonb = (value: unknown) => sql`${JSON.stringify(value)}::jsonb`;

/**
 * The one working-copy compare-and-swap: replaces the `set` columns, recomputes
 * the ledger from the merged values and inserts its entries in the same
 * statement. With an `author` the write bumps the revision and stamps them;
 * derived evidence written without one keeps the revision. Throws
 * SemanticDraftConflictError when the guarded row is gone or has moved on.
 */
export async function writeWorkingCopy(
  draft: SemanticDraft,
  options: {
    readonly set: WorkingCopyChange;
    readonly author?: string;
    /** Defaults to the revision `draft` read. */
    readonly expectedRevision?: number;
    readonly guard?: WorkingCopyGuard;
  },
): Promise<void> {
  const { set, author, guard = {} } = options;
  const resolutions = set.resolutions ?? draft.onboardingResolutions ?? [];
  const contract = set.contract && upgradeContract2To3(set.contract);
  const entries = draftLedgerEntries(
    set.schema ?? draft.schema,
    contract ?? draft.contract,
    resolutions,
  );
  const columns = [
    contract && sql`contract_json = ${jsonb(toPlainJson(contract))}`,
    set.schema && sql`schema_json = ${jsonb(set.schema)}`,
    set.businessProfile && sql`business_profile_json = ${jsonb(set.businessProfile)}`,
    set.setupAnswers && sql`setup_answers_json = ${jsonb(set.setupAnswers)}`,
    set.resolutions && sql`onboarding_resolutions_json = ${jsonb(set.resolutions)}`,
    sql`onboarding_entry_ids_json = ${jsonb(entries.map((entry) => entry.id))}`,
    author !== undefined &&
      sql`revision = revision + 1, updated_by_user_id = ${author}, updated_at = now()`,
  ].filter((column): column is SQL => Boolean(column));
  const schema = guard.schema === "current" ? draft.schema : guard.schema;
  const where = and(
    writable(draft.projectId, draft.deploymentDraftId, options.expectedRevision ?? draft.revision),
    schema && sql`schema_json = ${jsonb(schema)}`,
    guard.contract
      ? sql`contract_json = ${jsonb(toPlainJson(draft.storedContract ?? draft.contract))}`
      : undefined,
    guard.setupAnswers
      ? sql`COALESCE(setup_answers_json, 'null'::jsonb) = ${jsonb(draft.setupAnswers ?? null)}`
      : undefined,
    guard.extra,
  );
  const updated = await db.execute(sql`
    WITH working AS (
      UPDATE semantic_draft SET ${sql.join(columns, sql`, `)}
      WHERE ${where}
      RETURNING project_id, deployment_draft_id
    ), ledger AS (${ledgerInsert(entries)})
    SELECT project_id FROM working
  `);
  if (!updated.rows.length) throw new SemanticDraftConflictError();
}
