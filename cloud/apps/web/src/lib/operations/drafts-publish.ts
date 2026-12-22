import { DeploymentIntakeError } from "@hypequery/deployment";
import { z } from "zod";

import type { GateResult } from "@/lib/semantic-draft/checks/gate-types";
import { setupAnswersSchema } from "@/lib/semantic-draft/setup/setup-answers";

import { defineOperation } from "./define";
import { OperationError } from "./errors";
import { activationRefused } from "./releases";
import { assertWorkingDraft, draftInput, draftOf, withDraftErrors } from "./utils/drafts";
import { CONNECTION_FAILURES, gateConnectionFailure } from "./utils/connection-failure";
import { definedFields } from "./utils/fields";
import { record, sha256Hex, uuid } from "./utils/shapes";

/**
 * Drafts on their way to production as registry operations: list them, open
 * one, save it as a staging release, review it, run its number checks and
 * publish it. The rest of a draft's lifecycle is in draft-lifecycle.ts.
 */

// Services load when an operation runs, so reading the registry (the spec, the
// connector's tool list) never needs a database.
const drafts = () => import("@/lib/deployments/drafts");

/** The message, then each failing gate and its first issue. */
function gateFailures(message: string, gates: readonly GateResult[]): string {
  const failing = gates
    .filter((gate) => !gate.ok)
    .map((gate) => `${gate.gate}: ${gate.issues[0]?.message ?? "fails"}`);
  return [message, ...failing].join(" ");
}

const draftSummary = z.object({
  id: z.string(),
  name: z.string(),
  source: z.enum(["code", "chat"]),
  status: z.enum(["live", "ready", "unsaved"]),
  state: z
    .enum(["archived", "unsaved", "live", "behind", "changes", "ready"])
    .describe(
      "Finer than status: behind (Production moved; update first) and changes (unpublished working changes, e.g. held measures).",
    ),
  latestReleaseIdentity: z.string().nullable().describe("Pass as releaseIdentity to publish."),
  baseRevision: z.string().nullable().describe("Pass as expectedRevision to publish."),
  stale: z.boolean().describe("True when something else was published since this draft began."),
  stagingUrl: z.string(),
  updatedAt: z.string(),
});

export const draftsList = defineOperation({
  name: "drafts.list",
  summary: "List the project's drafts and whether each is ready to publish.",
  scope: "project",
  capability: "workspace:view",
  destructive: false,
  http: { method: "GET", path: "/projects/{project}/drafts" },
  input: z.object({
    project: z.string(),
    archived: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),
  }),
  output: z.object({ drafts: z.array(draftSummary) }),
  errors: [],
  handler: async ({ project }, input) => ({
    drafts: await (await drafts()).listProjectDrafts(project.project.id, input.archived),
  }),
});

async function projectDraft(projectId: string, draftId: string) {
  const { listProjectDrafts } = await drafts();
  const draft = (await listProjectDrafts(projectId)).find((entry) => entry.id === draftId);
  if (!draft) throw new OperationError("DRAFT_NOT_FOUND", "There is no open draft with that id.");
  return draft;
}

export const draftsChecks = defineOperation({
  name: "drafts.checks",
  summary: "Run hypequery's number checks on a code draft's saved release.",
  scope: "project",
  capability: "deployment:publish",
  destructive: false,
  http: { method: "POST", path: "/projects/{project}/drafts/{draft}/checks" },
  input: z.object({
    ...draftInput,
    rerun: z.boolean().optional().describe("Run again even when a result is stored."),
  }),
  output: z.object({
    status: z.enum(["checked", "unavailable"]),
    reason: z.string().optional(),
    failures: z.array(record),
    unverified: z.array(record),
    passed: z.number().int(),
  }),
  errors: ["DRAFT_NOT_FOUND", "DRAFT_NOT_CHECKABLE"],
  handler: async ({ project }, input) => {
    const draft = await projectDraft(project.project.id, input.draft);
    if (draft.source !== "code" || !draft.latestReleaseIdentity) {
      throw new OperationError(
        "DRAFT_NOT_CHECKABLE",
        "Only a code draft with a saved release has number checks to run here.",
      );
    }
    const [{ readVerifiedStoredDeploymentRelease }, { ensureCodeDraftChecks }] = await Promise.all([
      import("@/lib/control-plane/postgres"),
      import("@/lib/deployments/code-draft-check-store"),
    ]);
    const saved = await readVerifiedStoredDeploymentRelease(draft.latestReleaseIdentity);
    if (!saved || saved.projectId !== project.project.id) {
      throw new OperationError("DRAFT_NOT_CHECKABLE", "The saved draft could not be verified.");
    }
    const report = await ensureCodeDraftChecks({
      target: project.target,
      projectId: project.project.id,
      releaseIdentity: draft.latestReleaseIdentity,
      contract: saved.bundle.contract,
      rerun: input.rerun,
    });
    return {
      status: report.status,
      ...(report.reason ? { reason: report.reason } : {}),
      failures: [...report.failures],
      unverified: [...report.unverified],
      passed: report.passed,
    };
  },
});

export const draftsPromote = defineOperation({
  name: "drafts.promote",
  summary: "Publish a draft's saved release to production.",
  scope: "project",
  capability: "deployment:publish",
  destructive: true,
  http: { method: "POST", path: "/projects/{project}/drafts/{draft}/promote" },
  input: z.object({
    ...draftInput,
    releaseIdentity: sha256Hex.describe("The draft's latestReleaseIdentity you reviewed."),
    expectedRevision: sha256Hex
      .nullable()
      .describe("The live revision, or null for a first publish."),
    expectedWorkingRevision: z.number().int().positive().optional(),
    takeOwnership: z
      .boolean()
      .optional()
      .describe(
        "Code drafts over a model built in hypequery: true only after the user agreed the project is then managed in code.",
      ),
  }),
  output: z.object({
    status: z.enum(["activated", "already-active"]),
    version: z.string().nullable(),
    draftArchived: z.boolean(),
  }),
  errors: [
    "DRAFT_NOT_FOUND",
    "RELEASE_MOVED",
    "DRAFT_NOT_READY",
    "RELEASE_CHANGE_REFUSED",
    "OWNERSHIP_CHANGE_REQUIRED",
  ],
  handler: async ({ project, actor }, input) => {
    const { promoteDraft } = await import("@/lib/deployments/promote-service");
    const outcome = await promoteDraft({
      organizationId: actor.organizationId,
      userId: actor.userId,
      projectId: project.project.id,
      draftId: input.draft,
      releaseIdentity: input.releaseIdentity,
      expectedRevision: input.expectedRevision,
      ...definedFields(input, ["expectedWorkingRevision", "takeOwnership"]),
    }).catch(activationRefused);
    switch (outcome.status) {
      case "not-found":
        throw new OperationError("DRAFT_NOT_FOUND", "There is no draft with that id here.");
      case "release-changed":
      case "working-changed":
        throw new OperationError(
          "RELEASE_MOVED",
          "The draft was saved again since you reviewed it.",
        );
      case "base-changed":
      case "conflict":
        throw new OperationError(
          "RELEASE_MOVED",
          "Production changed since this draft began; update the draft first.",
        );
      // `issues` names each held measure and why, so an agent can fix them.
      case "not-verified-subset":
        throw new OperationError(
          "DRAFT_NOT_READY",
          "Some measures are held, or this isn't the current verified subset; resolve them, save, then publish.",
          [
            ...outcome.held.map((held) => ({
              path: `${held.dataset}.${held.measure}`,
              message: held.reasons.join(" ") || "Held.",
            })),
            ...outcome.blockingReasons.map((message) => ({ path: "(draft)", message })),
          ],
        );
      case "held-measures":
        throw new OperationError(
          "DRAFT_NOT_READY",
          "Some measures are held; resolve them first.",
          outcome.issues,
        );
      case "checks-failed":
        throw new OperationError("DRAFT_NOT_READY", outcome.error);
      case "empty":
        throw new OperationError("DRAFT_NOT_READY", "Add a dataset before publishing.");
      case "ownership-change":
        throw new OperationError(
          "OWNERSHIP_CHANGE_REQUIRED",
          "The live model was built in hypequery; this code draft would replace it.",
        );
      default:
        return {
          status: outcome.status,
          version: outcome.version?.label ?? null,
          draftArchived: outcome.draftArchived,
        };
    }
  },
});

export const draftsOpen = defineOperation({
  name: "drafts.open",
  summary:
    "Open your working draft (created on first use, with the ClickHouse schema discovered) or a named draft, and see what it holds.",
  scope: "project",
  capability: "deployment:publish",
  destructive: false,
  surfaces: { connectorScope: "build" },
  http: { method: "POST", path: "/projects/{project}/drafts/open" },
  input: z.object({
    project: z.string(),
    draft: uuid.optional().describe("A draft id; omit for your own working draft."),
  }),
  output: z.object({
    draft: z.object({
      id: z.string(),
      name: z.string(),
      revision: z.number().int(),
      identity: z
        .string()
        .nullable()
        .describe("The draft's content identity; drafts.save checks it hasn't changed."),
      stage: z
        .enum(["setup", "draft"])
        .describe("setup until the project's first publish, then draft."),
      setupAnswers: setupAnswersSchema
        .nullable()
        .describe("What the user said at setup, saved with drafts_setup; resume from here."),
    }),
    tables: z.array(z.object({ name: z.string(), database: z.string().optional() })),
    datasets: z.array(z.string()),
  }),
  errors: [
    "DRAFT_NOT_FOUND",
    "DRAFT_READ_ONLY",
    "STALE_REVISION",
    "CONNECTION_NOT_SAVED",
    ...CONNECTION_FAILURES,
  ],
  handler: async ({ project, actor }, input) => {
    const { openDraftSession } = await import("@/lib/assistant/draft-session");
    return withDraftErrors(
      async () => {
        const session = await openDraftSession({
          target: project,
          organizationId: actor.organizationId,
          userId: actor.userId,
          ...(input.draft ? { draftId: input.draft } : {}),
          approval: "auto",
        });
        assertWorkingDraft(session.draft);
        return {
          draft: {
            id: session.draft.deploymentDraftId,
            name: session.draft.name,
            revision: session.draft.revision,
            identity: (await import("@/lib/semantic-draft/publish/publish")).draftIdentityOf(
              session.draft.contract,
            ),
            stage: session.mode.conversation ?? "draft",
            setupAnswers: session.draft.setupAnswers ?? null,
          },
          tables: session.draft.schema.tables.map((table) => ({
            name: table.name,
            ...(table.database ? { database: table.database } : {}),
          })),
          datasets: session.draft.contract.datasets.map((dataset) => String(dataset.name)),
        };
      },
      { connection: true, conflict: "The draft changed while it was opening; open it again." },
    );
  },
});

export const draftsSave = defineOperation({
  name: "drafts.save",
  summary:
    "Save the draft as a staging release after its publish gates pass. Nothing goes live; publishing is drafts.promote.",
  scope: "project",
  capability: "deployment:publish",
  destructive: false,
  surfaces: { connectorScope: "build" },
  http: { method: "POST", path: "/projects/{project}/drafts/{draft}/save" },
  input: z.object({
    ...draftInput,
    expectedIdentity: sha256Hex
      .optional()
      .describe("From drafts.open; refuses if the draft changed since. Omit to save it as it is."),
  }),
  output: z.object({
    draftId: z.string(),
    name: z.string(),
    revision: z.number().int(),
    releaseIdentity: z.string().describe("Pass as releaseIdentity to drafts.promote."),
    stagingUrl: z.string(),
  }),
  errors: [
    "STALE_REVISION",
    "DRAFT_NOT_FOUND",
    "DRAFT_NOT_READY",
    "DRAFT_READ_ONLY",
    "CONNECTION_NOT_SAVED",
    ...CONNECTION_FAILURES,
  ],
  handler: async ({ project, actor }, input) => {
    const [{ saveWorkingDraft }, { loadOrCreateDraft }, { draftIdentityOf }] = await Promise.all([
      import("@/lib/semantic-draft/save"),
      import("@/lib/semantic-draft/draft/store"),
      import("@/lib/semantic-draft/publish/publish"),
    ]);
    let outcome;
    try {
      outcome = await withDraftErrors(
        async () => {
          const expectedIdentity =
            input.expectedIdentity ??
            draftIdentityOf((await loadOrCreateDraft(project, actor.userId, input.draft)).contract);
          if (!expectedIdentity) {
            throw new OperationError("DRAFT_NOT_READY", "Add at least one dataset before saving.");
          }
          return saveWorkingDraft({
            target: project,
            draftId: input.draft,
            userId: actor.userId,
            organizationId: actor.organizationId,
            role: actor.role,
            expectedDraftIdentity: expectedIdentity,
          });
        },
        { connection: true, conflict: "The draft changed while it was saving; open it again." },
      );
    } catch (error) {
      // A code-owned project, found by the release claim (0020 §6); the store's is mapped above.
      const { ProjectOwnershipError } = await import("@/lib/control-plane/authoring");
      if (error instanceof ProjectOwnershipError) {
        throw new OperationError("DRAFT_READ_ONLY", "This project's model lives in a repository.");
      }
      // Any other intake conflict is the draft moving under us: deleted,
      // archived, or edited by someone else while it saved.
      if (error instanceof DeploymentIntakeError && error.code === "HQ_INTAKE_CONFLICT") {
        throw new OperationError("STALE_REVISION", error.message);
      }
      throw error;
    }
    switch (outcome.status) {
      case "saved":
        return outcome.body;
      case "stale":
        throw new OperationError("STALE_REVISION", outcome.message);
      case "archived":
        throw new OperationError("DRAFT_NOT_FOUND", outcome.message);
      case "empty":
        throw new OperationError("DRAFT_NOT_READY", outcome.message);
      case "gates-failed": {
        const message = gateFailures("The draft doesn't pass its publish gates.", outcome.gates);
        throw (
          gateConnectionFailure(outcome.gates, message) ??
          new OperationError("DRAFT_NOT_READY", message)
        );
      }
      case "held":
        throw new OperationError("DRAFT_NOT_READY", gateFailures(outcome.message, outcome.gates));
    }
  },
});

export const draftsReview = defineOperation({
  name: "drafts.review",
  summary:
    "Review a saved draft before publishing: what changes against production, breaking changes, held measures and checks.",
  scope: "project",
  capability: "deployment:publish",
  destructive: false,
  http: { method: "GET", path: "/projects/{project}/drafts/{draft}/review" },
  input: z.object(draftInput),
  output: z.object({ review: record }),
  errors: ["DRAFT_NOT_FOUND", "RELEASE_MOVED"],
  handler: async (context, input) => {
    const resource = await draftOf(context, input.draft);
    const { readDraftReview } = await import("@/lib/deployments/draft-review");
    const review = await readDraftReview(resource);
    if (!review) {
      throw new OperationError(
        "RELEASE_MOVED",
        "The saved draft or Production couldn't be verified; save the draft again.",
      );
    }
    return { review };
  },
});
