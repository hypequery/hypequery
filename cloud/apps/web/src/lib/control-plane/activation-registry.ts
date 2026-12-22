import { randomUUID } from "node:crypto";
import { fieldSqlIssues, fieldSqlRefusal } from "./field-sql-guard";
import {
  DeploymentActivationError,
  validateDeploymentActivationRecord,
  type DeploymentActivationHistoryPage,
  type DeploymentActivationRecord,
  type DeploymentActivationRegistry,
  type DeploymentActivationRequest,
  type DeploymentActivationResult,
} from "@hypequery/deployment";
import {
  validateProtocolDeploymentReleaseTarget,
  type ProtocolDeploymentReleaseTarget,
} from "@hypequery/protocol";
import { and, asc, desc, eq, isNotNull, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  deploymentActivations,
  deploymentDrafts,
  deploymentReleases,
  deploymentVersions,
  projects,
} from "@/db/schema";
import { SHA256_HEX } from "@/lib/id-patterns";
import { recordOnboardingPublication } from "@/lib/onboarding/store";
import { protocolNameOfTarget } from "@/lib/projects/protocol-target";
import { prepareCloudDeploymentActivation } from "./activation-record";
import { isDirectDeployment } from "./authoring";
import { currentDeploymentSubmissionGuard } from "./deployment-guard";
import { currentDraftPromotion } from "./drafts";
import { readVerifiedStoredDeploymentRelease } from "./release-store";
import { currentVersionActivation } from "./version-activation";

/**
 * The activation registry in Postgres: which stored release is live for a
 * project, its history, and activating one. Activation is one statement that
 * checks and moves the serving pointer together: the `neon-http` database
 * driver, one of the two the app supports, has no interactive transactions.
 */

function activationError(
  code: ConstructorParameters<typeof DeploymentActivationError>[0],
  message: string,
  cause?: unknown,
): DeploymentActivationError {
  return new DeploymentActivationError(code, message, { cause });
}

function targetEquals(
  left: ProtocolDeploymentReleaseTarget,
  right: ProtocolDeploymentReleaseTarget,
): boolean {
  return left.project === right.project && left.environment === right.environment;
}

async function projectForTarget(targetInput: ProtocolDeploymentReleaseTarget) {
  const protocolName = protocolNameOfTarget(validateProtocolDeploymentReleaseTarget(targetInput));
  if (protocolName === null) return undefined;
  const rows = await db
    .select({
      id: projects.id,
      organizationId: projects.organizationId,
      currentRevision: projects.currentRevision,
    })
    .from(projects)
    .where(eq(projects.protocolName, protocolName))
    .limit(1);
  return rows[0];
}

function recordFromRow(
  target: ProtocolDeploymentReleaseTarget,
  row: typeof deploymentActivations.$inferSelect,
  releaseTarget?: ProtocolDeploymentReleaseTarget,
): DeploymentActivationRecord {
  const record = {
    kind: "hypequery-deployment-activation",
    version: 1,
    revision: row.revision,
    target,
    releaseIdentity: row.releaseIdentity,
    previousRevision: row.previousRevision,
    previousReleaseIdentity: row.previousReleaseIdentity,
    activatedAt: row.activatedAt.toISOString(),
  } as const;
  try {
    return validateDeploymentActivationRecord(record);
  } catch (error) {
    // Revisions hash the target too. An activation made before the project split (or
    // before its project was split out) hashed its release's own target; return
    // that verified record rather than changing its target under a revision.
    if (!releaseTarget || targetEquals(releaseTarget, target)) throw error;
    return validateDeploymentActivationRecord({ ...record, target: releaseTarget });
  }
}

/** The activation joined with its release's immutable envelope target. */
async function activationRows(projectId: string, revision?: string) {
  const rows = await db
    .select({ activation: deploymentActivations, envelope: deploymentReleases.envelope })
    .from(deploymentActivations)
    .innerJoin(
      deploymentReleases,
      and(
        eq(deploymentReleases.identity, deploymentActivations.releaseIdentity),
        eq(deploymentReleases.projectId, deploymentActivations.projectId),
      ),
    )
    .where(
      revision === undefined
        ? eq(deploymentActivations.projectId, projectId)
        : and(
            eq(deploymentActivations.projectId, projectId),
            eq(deploymentActivations.revision, revision),
          ),
    )
    .orderBy(asc(deploymentActivations.activatedAt));
  return rows.map((row) => ({ activation: row.activation, releaseTarget: row.envelope.target }));
}

async function activationHistory(target: ProtocolDeploymentReleaseTarget) {
  const project = await projectForTarget(target);
  if (!project) return [];
  return (await activationRows(project.id)).map((row) =>
    recordFromRow(target, row.activation, row.releaseTarget),
  );
}

/**
 * Why an activation was refused, where the activation statement can tell:
 * - revision-changed: the live revision is not the one the caller expected.
 * - draft-release: the release was only ever saved to a draft; publish the draft.
 * - ownership: the release's authoring source may not replace the live model (0020 §5).
 * - version-missing: the rollback's version does not name this release.
 * - draft-changed: the promoted draft moved, was archived, or its working copy changed.
 */
export type DeploymentActivationRefusal =
  "revision-changed" | "draft-release" | "ownership" | "version-missing" | "draft-changed";

type CloudActivationResult =
  | Exclude<DeploymentActivationResult, { status: "conflict" }>
  | {
      readonly status: "conflict";
      readonly current: DeploymentActivationRecord | null;
      readonly reason: DeploymentActivationRefusal;
    };

function refused(
  current: DeploymentActivationRecord | null | undefined,
  reason: DeploymentActivationRefusal,
): CloudActivationResult {
  return Object.freeze({ status: "conflict" as const, current: current ?? null, reason });
}

/** The live version's published number at an activation revision, if it has one. */
async function publishedVersionAt(revision: string) {
  const [row] = await db
    .select({ number: deploymentActivations.publishedVersion })
    .from(deploymentActivations)
    .where(eq(deploymentActivations.revision, revision))
    .limit(1);
  return row?.number;
}

/**
 * The live activation is already what was asked for: the release and, for a
 * rollback, the version, so a retry is idempotent.
 */
async function liveAsRequested(
  current: DeploymentActivationRecord,
  releaseIdentity: string,
  rollbackVersion: number | undefined,
) {
  if (current.releaseIdentity !== releaseIdentity) return false;
  return (
    rollbackVersion === undefined ||
    (await publishedVersionAt(current.revision)) === rollbackVersion
  );
}

type WorkingCopyExpectation = {
  readonly expectedWorkingRevision?: number;
  readonly expectedWorkingSchema?: unknown;
};

/*
 * Fragments both activation statements share as they are. Only these: the
 * statements differ on purpose everywhere else. `working` names the CTE that
 * locked the promoted draft's working copy.
 */

/** The working copy is still at the revision the publisher read, when they gave one. */
function workingRevisionMatches(
  working: "working" | "locked_working",
  promotion: WorkingCopyExpectation | undefined,
) {
  const revision = promotion?.expectedWorkingRevision ?? null;
  return sql`(${revision}::integer IS NULL OR EXISTS (SELECT 1 FROM ${sql.raw(working)} WHERE revision = ${revision}::integer))`;
}

/** The working copy's schema is still the one the publisher read, when they gave one. */
function workingSchemaMatches(
  working: "working" | "locked_working",
  promotion: WorkingCopyExpectation | undefined,
) {
  const schema = promotion?.expectedWorkingSchema
    ? JSON.stringify(promotion.expectedWorkingSchema)
    : null;
  return sql`(${schema}::jsonb IS NULL OR EXISTS (SELECT 1 FROM ${sql.raw(working)} WHERE schema_json = ${schema}::jsonb))`;
}

/** The project's live activation, when its release was authored in `source`. */
function liveReleaseFrom(source: "chat" | "code") {
  return sql`SELECT 1 FROM deployment_activation live
              JOIN deployment_release live_release ON live_release.identity = live.release_identity
              WHERE live.project_id = p.id AND live.revision = p.current_revision
                AND live_release.source = ${sql.raw(`'${source}'`)}`;
}

/**
 * The draft's promotion to this release already committed: a retry or a
 * second click after a successful publish. `previousRevision` is the live
 * revision the promotion replaced, when the caller knows it.
 */
export async function draftPromotionCompleted(input: {
  readonly draftId: string;
  readonly releaseIdentity: string;
  readonly current: DeploymentActivationRecord;
  readonly previousRevision?: string | null;
}) {
  if (input.current.releaseIdentity !== input.releaseIdentity) return false;
  if (
    input.previousRevision !== undefined &&
    input.current.previousRevision !== input.previousRevision
  )
    return false;
  const rows = await db
    .select({ id: deploymentDrafts.id })
    .from(deploymentDrafts)
    .where(
      and(
        eq(deploymentDrafts.id, input.draftId),
        eq(deploymentDrafts.latestReleaseIdentity, input.releaseIdentity),
        eq(deploymentDrafts.baseRevision, input.current.revision),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/** Core's registry, whose refusals also say why (still assignable to Core's result). */
type CloudDeploymentActivationRegistry = Omit<DeploymentActivationRegistry, "activate"> & {
  activate(request: DeploymentActivationRequest): Promise<CloudActivationResult>;
};

export const postgresDeploymentActivationRegistry: CloudDeploymentActivationRegistry = {
  async current(target) {
    const project = await projectForTarget(target);
    if (!project?.currentRevision) return undefined;
    const [row] = await activationRows(project.id, project.currentRevision);
    return row ? recordFromRow(target, row.activation, row.releaseTarget) : undefined;
  },

  async history(target) {
    return Object.freeze(await activationHistory(target));
  },

  async historyPage(target, query): Promise<DeploymentActivationHistoryPage> {
    const history = await activationHistory(target);
    let end = history.length;
    if (query.before !== undefined) {
      end = history.findIndex((record) => record.revision === query.before);
      if (end < 0) {
        throw activationError(
          "HQ_DEPLOYMENT_ACTIVATION_INVALID_REQUEST",
          "Deployment activation history cursor was not found.",
        );
      }
    }
    const start = Math.max(0, end - query.limit);
    const activations = Object.freeze(history.slice(start, end));
    return Object.freeze({
      activations,
      nextBefore: start > 0 ? (activations[0]?.revision ?? null) : null,
    });
  },

  async activate(request): Promise<CloudActivationResult> {
    const target = validateProtocolDeploymentReleaseTarget(request.target);
    if (
      !SHA256_HEX.test(request.releaseIdentity) ||
      (request.expectedRevision !== null && !SHA256_HEX.test(request.expectedRevision))
    ) {
      throw activationError(
        "HQ_DEPLOYMENT_ACTIVATION_INVALID_REQUEST",
        "Deployment activation identities are invalid.",
      );
    }
    const release = await readVerifiedStoredDeploymentRelease(request.releaseIdentity);
    if (!release) {
      throw activationError(
        "HQ_DEPLOYMENT_ACTIVATION_RELEASE_NOT_FOUND",
        `Deployment release is not stored: ${request.releaseIdentity}`,
      );
    }
    const project = await projectForTarget(target);
    if (!project) {
      throw activationError(
        "HQ_DEPLOYMENT_ACTIVATION_INVALID_REQUEST",
        "Deployment target not found.",
      );
    }
    // The release row's project is the authority. A release stored before track
    // X keeps the target its bytes were hashed with (an environment, or the
    // project it was split from); it may only be activated in its own project.
    if (release.projectId !== project.id) {
      throw activationError(
        "HQ_DEPLOYMENT_ACTIVATION_TARGET_MISMATCH",
        "Deployment release target does not match the activation target.",
      );
    }
    // A release stored before intake refused it isn't served again.
    const sqlIssues = fieldSqlIssues(release.bundle.contract);
    if (sqlIssues.length) {
      throw activationError("HQ_DEPLOYMENT_ACTIVATION_INVALID_REQUEST", fieldSqlRefusal(sqlIssues));
    }
    const promotion = currentDraftPromotion();
    const publication = currentVersionActivation();
    const current = await this.current(target);
    let rollbackVersion = publication?.rollbackVersion;
    // The legacy restore API addresses a release instead of a version. Keep it a
    // rollback; named promotion and direct CLI deploys are new publications.
    if (
      rollbackVersion === undefined &&
      !promotion &&
      !isDirectDeployment() &&
      current?.releaseIdentity !== request.releaseIdentity
    ) {
      rollbackVersion = (
        await db
          .select({ number: deploymentVersions.number })
          .from(deploymentVersions)
          .where(
            and(
              eq(deploymentVersions.projectId, project.id),
              eq(deploymentVersions.releaseIdentity, request.releaseIdentity),
            ),
          )
          .orderBy(desc(deploymentVersions.number))
          .limit(1)
      )[0]?.number;
    }
    if (promotion && (current?.revision ?? null) !== promotion.baseRevision) {
      // A second click whose first promotion already committed is idempotent.
      if (
        current &&
        (await draftPromotionCompleted({
          draftId: promotion.draftId,
          releaseIdentity: request.releaseIdentity,
          current,
          previousRevision: promotion.baseRevision,
        }))
      ) {
        return Object.freeze({ status: "already-active" as const, activation: current });
      }
      return refused(current, "revision-changed");
    }
    // A retried rollback whose version is already live is idempotent even with a
    // stale expectedRevision, matching the raced path below.
    if (current && (await liveAsRequested(current, request.releaseIdentity, rollbackVersion))) {
      if (promotion) {
        // A new draft can contain the already-live model. Complete its lifecycle
        // without allocating another version or moving the serving pointer.
        const archived = await db.execute(sql`
          WITH locked_project AS MATERIALIZED (
            SELECT id FROM project WHERE id = ${project.id}
              AND current_revision = ${current.revision} FOR UPDATE
          ), named AS MATERIALIZED (
            SELECT d.* FROM deployment_draft d JOIN locked_project p ON p.id = d.project_id
            WHERE d.id = ${promotion.draftId}
              AND d.latest_release_identity = ${request.releaseIdentity}
              AND d.base_revision IS NOT DISTINCT FROM ${promotion.baseRevision}
            FOR UPDATE OF d
          ), working AS MATERIALIZED (
            SELECT s.revision, s.schema_json FROM semantic_draft s JOIN named d ON d.id = s.deployment_draft_id
            FOR UPDATE OF s
          ), updated AS (
            UPDATE deployment_draft d SET base_revision = ${current.revision},
              archived_at = CASE WHEN d.source = 'code' OR NOT EXISTS (SELECT 1 FROM working)
                OR EXISTS (SELECT 1 FROM working WHERE revision = ${promotion.archiveWorkingRevision ?? null}::integer)
                THEN now() ELSE NULL END
            FROM named n WHERE d.id = n.id AND d.archived_at IS NULL
              AND ${workingRevisionMatches("working", promotion)}
              AND ${workingSchemaMatches("working", promotion)}
            RETURNING d.id, d.archived_at
          ), archived_working AS (
            UPDATE semantic_draft s SET archived_at = d.archived_at, revision = s.revision + 1,
              updated_at = now()
            FROM updated d WHERE s.deployment_draft_id = d.id AND d.archived_at IS NOT NULL
            RETURNING s.deployment_draft_id
          ) SELECT id FROM updated
        `);
        if (archived.rows.length !== 1) {
          // Archived by the promotion that made it live: a retry, not a conflict.
          const completed =
            (
              await db
                .select({ id: deploymentDrafts.id })
                .from(deploymentDrafts)
                .where(
                  and(
                    eq(deploymentDrafts.id, promotion.draftId),
                    isNotNull(deploymentDrafts.archivedAt),
                  ),
                )
                .limit(1)
            ).length > 0 &&
            (await draftPromotionCompleted({
              draftId: promotion.draftId,
              releaseIdentity: request.releaseIdentity,
              current,
            }));
          if (!completed) return refused(current, "draft-changed");
        }
      }
      return Object.freeze({ status: "already-active" as const, activation: current });
    }
    if ((current?.revision ?? null) !== request.expectedRevision) {
      return refused(current, "revision-changed");
    }
    // Decision 0020 §5: the project's owner follows the release that goes live.
    // A rollback may change it; a code release may take over unless the live
    // model was built in the app, which needs the user's explicit agreement; a
    // the app's release never takes over a code-owned project except by rollback.
    const takeOwnership =
      promotion?.takeOwnership === true ||
      (isDirectDeployment() && currentDeploymentSubmissionGuard().takeOwnership === true);
    // The draft ledger's read-time statuses, frozen with the release it publishes.
    const ledgerStatus = promotion
      ? await promotion.readLedgerStatus(project.id, promotion.draftId)
      : {};
    const activation = prepareCloudDeploymentActivation({
      target,
      releaseIdentity: request.releaseIdentity,
      previousRevision: current?.revision ?? null,
      previousReleaseIdentity: current?.releaseIdentity ?? null,
      activatedAt: new Date().toISOString(),
    });
    // The release's draft: the one being promoted, or the one it was saved in.
    const promotedDraftId = sql`COALESCE(${promotion?.draftId ?? null}::text, r.draft_id)`;
    const promotedDraftName = sql`(SELECT name FROM deployment_draft WHERE id = ${promotedDraftId})`;
    const result = await db.execute(sql`
      WITH locked_project AS MATERIALIZED (
        -- Ownership and the serving pointer are the project's (0020 §5).
        SELECT p.id, p.organization_id, p.slug, p.current_revision,
          p.published_version_counter, p.managed_by
        FROM project p
        WHERE p.id = ${project.id}
        FOR UPDATE
      ), locked_draft AS MATERIALIZED (
        SELECT d.id, d.project_id, d.latest_release_identity, d.base_revision, d.source, d.archived_at
        FROM deployment_draft d JOIN locked_project p ON p.id = d.project_id
        WHERE d.id = ${promotion?.draftId ?? null}
        FOR UPDATE OF d
      ), locked_working AS MATERIALIZED (
        SELECT s.deployment_draft_id, s.revision, s.schema_json, s.onboarding_entry_ids_json
        FROM semantic_draft s JOIN locked_draft d ON d.id = s.deployment_draft_id
        WHERE s.project_id = d.project_id
        FOR UPDATE OF s
      ), checks AS MATERIALIZED (
        -- Each refusal is its own column, so a refused activation says why.
        SELECT p.id,
          p.current_revision IS NOT DISTINCT FROM ${request.expectedRevision} AS revision_ok,
          -- The owner follows the live release (0020 §5): a release from the
          -- other source takes over only by rollback, or for code when the
          -- live model is not app-built or the user agreed to take over.
          COALESCE((p.managed_by IS NULL OR p.managed_by = r.source
            OR ${rollbackVersion !== undefined}
            OR (r.source = 'code' AND (${takeOwnership} OR NOT EXISTS (
              ${liveReleaseFrom("chat")}
            ))))
            -- An app release never replaces a model live from code, except by rolling back.
            AND (r.source <> 'chat' OR ${rollbackVersion !== undefined} OR NOT EXISTS (
              ${liveReleaseFrom("code")}
            )), false) AS owner_ok,
          -- A release saved to a draft goes live by promoting the draft.
          COALESCE(r.draft_id IS NULL OR ${isDirectDeployment()} OR ${promotion?.draftId ?? null}::text IS NOT NULL OR EXISTS (
            SELECT 1 FROM deployment_activation a WHERE a.project_id = r.project_id AND a.release_identity = r.identity
          ), false) AS published_ok,
          r.identity IS NOT NULL AS release_ok,
          (${rollbackVersion ?? null}::integer IS NULL OR EXISTS (
            SELECT 1 FROM deployment_version v WHERE v.project_id = p.id
              AND v.number = ${rollbackVersion ?? null} AND v.release_identity = ${activation.releaseIdentity}
          )) AS version_ok,
          (${promotion?.draftId ?? null}::text IS NULL OR EXISTS (
            SELECT 1 FROM locked_draft d
            WHERE d.id = ${promotion?.draftId ?? null}
              AND d.archived_at IS NULL
              AND d.project_id = p.id
              AND d.latest_release_identity = ${activation.releaseIdentity}
              AND d.base_revision IS NOT DISTINCT FROM p.current_revision
              AND ${workingRevisionMatches("locked_working", promotion)}
              AND ${workingSchemaMatches("locked_working", promotion)}
          )) AS draft_ok
        FROM locked_project p
        LEFT JOIN deployment_release r
          ON r.project_id = p.id AND r.identity = ${activation.releaseIdentity}
      ), inserted AS (
        INSERT INTO deployment_activation (
          revision, project_id, release_identity, previous_revision,
          previous_release_identity, activated_at, published_version, action, activated_by_user_id, activated_by_credential_id
        )
        SELECT
          ${activation.revision}, p.id, ${activation.releaseIdentity},
          ${activation.previousRevision}, ${activation.previousReleaseIdentity},
          ${activation.activatedAt}::timestamptz,
          COALESCE(${rollbackVersion ?? null}::integer, p.published_version_counter + 1),
          ${rollbackVersion === undefined ? "publish" : "rollback"},
          ${publication?.userId ?? null}::text,
          ${publication ? (publication.credentialId ?? null) : null}::text
        FROM locked_project p JOIN checks c ON c.id = p.id
        WHERE c.revision_ok AND c.release_ok AND c.owner_ok AND c.published_ok
          AND c.version_ok AND c.draft_ok
        ON CONFLICT DO NOTHING
        RETURNING revision, project_id, published_version, activated_by_user_id, activated_by_credential_id
      ), versioned AS (
        INSERT INTO deployment_version (project_id, number, release_identity, first_activation_revision,
          published_at, published_by_user_id, published_by_credential_id, source, draft_id, draft_name, base_revision)
        SELECT inserted.project_id, inserted.published_version, r.identity, inserted.revision,
          ${activation.activatedAt}::timestamptz, inserted.activated_by_user_id, inserted.activated_by_credential_id,
          r.source, ${promotedDraftId},
          ${promotedDraftName},
          ${activation.previousRevision}::text
        FROM inserted JOIN deployment_release r ON r.identity = ${activation.releaseIdentity}
        WHERE ${rollbackVersion === undefined}
        RETURNING number, project_id, release_identity
      ), product_activation AS (
        -- Durable product state, committed with the first publication. Later
        -- publications are versions, not another first-publish milestone.
        INSERT INTO project_activation_event (
          id, project_id, milestone, source, event_key, release_identity, occurred_at
        )
        SELECT gen_random_uuid()::text, v.project_id, 'published_first_release', 'publication',
          repeat('0', 64), v.release_identity, ${activation.activatedAt}::timestamptz
        FROM versioned v WHERE v.number = 1
        ON CONFLICT DO NOTHING
      ), ledger_snapshot AS (
        INSERT INTO onboarding_ledger_release (project_id, release_identity, entries_json)
        SELECT v.project_id, v.release_identity, COALESCE((
          -- Frozen as the draft's ledger reads (readDraftLedger), so an entry it
          -- calls stale is published as stale, never as the active row it was stored as.
          SELECT jsonb_agg(COALESCE(${JSON.stringify(ledgerStatus)}::jsonb -> e.id, e.entry_json) ORDER BY e.id)
          FROM onboarding_entry e
          JOIN locked_working w ON w.deployment_draft_id = e.draft_id
          WHERE e.project_id = v.project_id
            AND (w.onboarding_entry_ids_json ? e.id OR e.id IN (
              SELECT DISTINCT ON (p.proposal_json#>>'{entry,logicalKey}') p.proposal_json#>>'{entry,id}'
              FROM onboarding_document_proposal p
              WHERE p.project_id = e.project_id AND p.draft_id = e.draft_id AND p.proposal_json->>'status' = 'applied'
              ORDER BY p.proposal_json#>>'{entry,logicalKey}', p.proposal_json#>>'{entry,recordedAt}' DESC, p.proposal_json#>>'{entry,id}' DESC
            ))
            AND EXISTS (
              SELECT 1 FROM deployment_release r
              JOIN deployment_bundle b ON b.identity = r.bundle_identity,
                jsonb_array_elements(b.contract_json->'datasets') dataset
              WHERE r.identity = v.release_identity
                AND CASE WHEN jsonb_array_length(COALESCE(e.entry_json#>'{appliesTo,measures}', '[]'::jsonb)) > 0
                  THEN EXISTS (SELECT 1 FROM jsonb_array_elements(dataset->'measures') measure
                    WHERE (e.entry_json#>'{appliesTo,measures}') ? ((dataset->>'name') || '.' || (measure->>'name')))
                  ELSE (e.entry_json#>'{appliesTo,tables}') ? (dataset->>'source') END
            )
        ), '[]'::jsonb)
        FROM versioned v
        ON CONFLICT DO NOTHING
      ), updated AS (
        -- The owner follows the release that goes live (0020 §5).
        UPDATE project p
        SET current_revision = inserted.revision,
            published_version_counter = GREATEST(p.published_version_counter, inserted.published_version),
            managed_by = r.source
        FROM inserted
        JOIN deployment_release r ON r.identity = ${activation.releaseIdentity}
        WHERE p.id = inserted.project_id
        RETURNING p.id
      )
      , updated_draft AS (
        UPDATE deployment_draft d SET base_revision = inserted.revision,
          archived_at = CASE WHEN d.source = 'code'
            OR NOT EXISTS (SELECT 1 FROM locked_working)
            OR EXISTS (SELECT 1 FROM locked_working s WHERE s.revision = ${promotion?.archiveWorkingRevision ?? null}::integer)
            THEN ${activation.activatedAt}::timestamptz ELSE NULL END
        FROM inserted WHERE d.id = ${promotion?.draftId ?? null}
        RETURNING d.id, d.archived_at
      ), archived_working AS (
        UPDATE semantic_draft s SET archived_at = d.archived_at,
          revision = s.revision + 1, updated_at = now()
        FROM updated_draft d WHERE s.deployment_draft_id = d.id AND d.archived_at IS NOT NULL
        RETURNING s.deployment_draft_id
      )
      -- The audit event commits with the activation or not at all. A
      -- CLI sign-in acts as its user; any other deployment credential is a key.
      , audited AS (
        INSERT INTO audit_event (
          id, organization_id, project_id, actor_type, actor_user_id, actor_credential_id,
          action, target_type, target_id, metadata_json, created_at
        )
        SELECT ${randomUUID()}, p.organization_id, p.id,
          CASE
            WHEN inserted.activated_by_credential_id IS NOT NULL AND c.kind IS DISTINCT FROM 'cli' THEN 'api_key'
            WHEN inserted.activated_by_user_id IS NOT NULL THEN 'user'
            ELSE 'system'
          END,
          inserted.activated_by_user_id, inserted.activated_by_credential_id,
          ${rollbackVersion === undefined ? "release.published" : "release.rolled_back"},
          'deployment_version', 'v' || inserted.published_version,
          jsonb_build_object(
            'version', inserted.published_version,
            'projectId', inserted.project_id,
            'project', p.slug,
            'releaseIdentity', r.identity,
            'revision', inserted.revision,
            'previousRevision', ${activation.previousRevision}::text,
            'source', r.source,
            'previousOwner', p.managed_by,
            'draftId', ${promotedDraftId},
            'draftName', ${promotedDraftName}
          ),
          ${activation.activatedAt}::timestamptz
        FROM inserted
        JOIN locked_project p ON p.id = inserted.project_id
        JOIN deployment_release r ON r.identity = ${activation.releaseIdentity}
        LEFT JOIN deployment_credential c ON c.id = inserted.activated_by_credential_id
        RETURNING id
      )
      SELECT (SELECT revision FROM inserted) AS revision, c.revision_ok, c.release_ok,
        c.owner_ok, c.published_ok, c.version_ok, c.draft_ok
      FROM checks c
    `);
    const outcome = result.rows[0] as
      | {
          revision: string | null;
          revision_ok: boolean;
          release_ok: boolean;
          owner_ok: boolean;
          published_ok: boolean;
          version_ok: boolean;
          draft_ok: boolean;
        }
      | undefined;
    if (outcome?.revision) {
      if (rollbackVersion === undefined) await recordOnboardingPublication(project.organizationId);
      return Object.freeze({ status: "activated" as const, activation });
    }
    const racedCurrent = await this.current(target);
    if (
      racedCurrent &&
      (await liveAsRequested(racedCurrent, request.releaseIdentity, rollbackVersion))
    ) {
      return Object.freeze({ status: "already-active" as const, activation: racedCurrent });
    }
    // A raced pointer explains itself; otherwise the statement says which check refused.
    const reason: DeploymentActivationRefusal =
      !outcome ||
      !outcome.revision_ok ||
      (racedCurrent?.revision ?? null) !== request.expectedRevision
        ? "revision-changed"
        : !outcome.release_ok || !outcome.published_ok
          ? "draft-release"
          : !outcome.owner_ok
            ? "ownership"
            : !outcome.version_ok
              ? "version-missing"
              : !outcome.draft_ok
                ? "draft-changed"
                : "revision-changed";
    return refused(racedCurrent, reason);
  },
};
