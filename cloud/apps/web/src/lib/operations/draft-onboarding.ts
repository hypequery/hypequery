import { z } from "zod";

import { setupAnswersSchema } from "@/lib/semantic-draft/setup/setup-answers";
import { runStatuses } from "@/lib/semantic-draft/runs/status";
import { defineOperation } from "./define";
import { OperationError } from "./errors";
import { assertWorkingDraft, draftInput, withDraftErrors } from "./utils/drafts";
import { record, uuid } from "./utils/shapes";

/**
 * Draft onboarding as registry operations: the setup
 * answers on a draft, what discovery found and the user's answers, and the
 * background checks. There is no build-path choice: where a model lives
 * follows its live release (decision 0020).
 */

/** The draft's errors as operation errors; the run and answer routes map them the same way. */
const draftCall = <T>(run: () => Promise<T>) =>
  withDraftErrors(run, { conflict: "The draft changed since you read it." });

const runShape = z
  .object({
    id: z.string(),
    status: z.enum(runStatuses),
    reason: z.string().optional(),
    coverage: z.record(z.string(), z.number()),
  })
  .passthrough();

export const draftsSetup = defineOperation({
  name: "drafts.setup",
  summary:
    "Save what the user said about the project on a draft: what it's for, who it serves, the tables to model, priority metrics and one number they trust.",
  scope: "project",
  capability: "deployment:publish",
  destructive: false,
  surfaces: { connectorScope: "build" },
  http: { method: "PATCH", path: "/projects/{project}/drafts/{draft}/setup" },
  input: z.object({
    ...draftInput,
    expectedRevision: z
      .number()
      .int()
      .positive()
      .describe("The draft's revision from drafts_open."),
    answers: setupAnswersSchema.describe(
      "The user's own statements; tables must be names drafts_open listed.",
    ),
  }),
  output: z.object({ revision: z.number().int(), answers: setupAnswersSchema }),
  errors: ["DRAFT_NOT_FOUND", "DRAFT_READ_ONLY", "STALE_REVISION"],
  handler: async ({ project, actor }, input) => {
    const [store, { setupTables }] = await Promise.all([
      import("@/lib/semantic-draft/draft/store"),
      import("@/lib/semantic-draft/setup/setup"),
    ]);
    return draftCall(async () => {
      const draft = await store.loadOrCreateDraft(project, actor.userId, input.draft);
      assertWorkingDraft(draft, input.expectedRevision);
      const available = new Set(setupTables(draft.schema).map((table) => table.name));
      const unknown = input.answers.tables.filter((name) => !available.has(name));
      if (unknown.length > 0) {
        throw new OperationError(
          "INVALID_INPUT",
          `These tables aren't in the draft's schema: ${unknown.join(", ")}.`,
          [{ path: "answers.tables", message: "Use table names from drafts_open." }],
        );
      }
      const answers = {
        ...input.answers,
        tables: [...new Set(input.answers.tables)],
        audiences: [...new Set(input.answers.audiences)],
      };
      await store.saveSetupAnswers(
        project.project.id,
        input.draft,
        draft.revision,
        actor.userId,
        answers,
      );
      return { revision: draft.revision + 1, answers };
    });
  },
});

export const draftsFindings = defineOperation({
  name: "drafts.findings",
  summary:
    "List what discovery found that changes numbers (internal rows, mixed units, versioned rows, grain, customer scope…), each with the question to ask the user and the measures it affects.",
  scope: "project",
  capability: "deployment:publish",
  destructive: false,
  surfaces: { connectorScope: "build" },
  http: { method: "GET", path: "/projects/{project}/drafts/{draft}/findings" },
  input: z.object(draftInput),
  output: z.object({
    revision: z.number().int(),
    issues: z.array(record).describe("Answer each with drafts_answer, passing its id and token."),
    numberFindings: z.array(record),
  }),
  errors: ["DRAFT_NOT_FOUND", "DRAFT_READ_ONLY"],
  handler: async ({ project, actor }, input) => {
    const [store, issues, numbers, samples, policyStore, agent] = await Promise.all([
      import("@/lib/semantic-draft/draft/store"),
      import("@/lib/semantic-draft/issues/issues"),
      import("@/lib/semantic-draft/evidence/number-findings"),
      import("@hypequery/onboard-engine/sample-policy"),
      import("@/lib/clickhouse/sample-policy-store"),
      import("./utils/agent-findings"),
    ]);
    return draftCall(async () => {
      // A read (GET, `readOnlyHint`): the stored draft, never created or claimed.
      const draft = await store.loadDraft(project, actor.userId, input.draft);
      const open = issues.onboardingIssues(
        draft.schema,
        draft.contract,
        draft.onboardingResolutions ?? [],
      );
      const policy = await policyStore.readSamplePolicy(project.project.id);
      const safe = samples.schemaForAssistant(draft.schema, policy);
      return {
        revision: draft.revision,
        issues: agent.agentIssues(open, safe.analysis?.findings ?? []),
        // An agent sees no value the sample policy withholds.
        numberFindings: numbers.numberFindings(
          draft.schema,
          draft.contract,
          draft.businessProfile,
          open,
          samples.withheldBy(draft.schema, policy),
        ),
      };
    });
  },
});

export const draftsAnswer = defineOperation({
  name: "drafts.answer",
  summary:
    "Record the user's answers to findings: approve the proposed default, reject it (remove, or their own alternative), or decide later. Each answer becomes the member's decision in the draft's evidence ledger and can release held measures, so ask the user first.",
  scope: "project",
  capability: "deployment:publish",
  destructive: true,
  surfaces: { connectorScope: "build" },
  http: { method: "POST", path: "/projects/{project}/drafts/{draft}/answers" },
  input: z.object({
    ...draftInput,
    expectedRevision: z.number().int().positive(),
    answers: z
      .array(
        z.object({
          issueId: z.string().min(1).max(500),
          token: z.string().length(32).describe("The issue's token from drafts_findings."),
          answer: z.enum(["approve", "reject", "later"]),
          alternative: z.enum(["remove", "custom"]).optional(),
          text: z.string().max(2000).optional().describe("The user's alternative, in their words."),
        }),
      )
      .min(1)
      .max(50),
  }),
  output: z.object({ revision: z.number().int(), summary: z.string() }),
  errors: [
    "DRAFT_NOT_FOUND",
    "DRAFT_READ_ONLY",
    "STALE_REVISION",
    "FINDINGS_CHANGED",
    "DRAFT_NOT_READY",
  ],
  handler: async ({ project, actor }, input) => {
    const [store, issues, gates, agent] = await Promise.all([
      import("@/lib/semantic-draft/draft/store"),
      import("@/lib/semantic-draft/issues/issues"),
      import("@/lib/semantic-draft/checks/gates"),
      import("./utils/agent-findings"),
    ]);
    return draftCall(async () => {
      const draft = await store.loadOrCreateDraft(project, actor.userId, input.draft);
      assertWorkingDraft(draft, input.expectedRevision);
      const current = agent.fingerprintsByToken(
        issues.onboardingIssues(draft.schema, draft.contract, draft.onboardingResolutions ?? []),
      );
      const answers = input.answers.map(({ token, ...answer }, index) => {
        const fingerprint = current.get(`${answer.issueId}:${token}`);
        if (!fingerprint) {
          throw new OperationError(
            "FINDINGS_CHANGED",
            `Finding ${answer.issueId} changed or no longer applies.`,
          );
        }
        const parsed = issues.issueAnswerSchema.safeParse({ ...answer, fingerprint });
        if (!parsed.success) {
          throw new OperationError(
            "INVALID_INPUT",
            parsed.error.issues[0]?.message ?? "Invalid answer.",
            parsed.error.issues.map((issue) => ({
              path: `answers.${index}`,
              message: issue.message,
            })),
          );
        }
        return parsed.data;
      });
      let result;
      try {
        result = issues.applyIssueAnswers({
          schema: draft.schema,
          contract: draft.contract,
          resolutions: draft.onboardingResolutions,
          answers,
          userId: actor.userId,
        });
      } catch (error) {
        throw new OperationError(
          "FINDINGS_CHANGED",
          error instanceof Error ? error.message : "The findings changed.",
        );
      }
      const protocol = gates.gateProtocol(result.contract);
      if (!protocol.ok) {
        throw new OperationError(
          "DRAFT_NOT_READY",
          "These answers would leave an invalid model; choose differently.",
        );
      }
      await store.saveOnboardingAnswers(
        project.project.id,
        input.draft,
        draft.revision,
        actor.userId,
        result.contract,
        result.resolutions,
      );
      return {
        revision: draft.revision + 1,
        summary: issues.issueAnswersRequest(result.resolutions.slice(-answers.length)),
      };
    });
  },
});

export const draftsRunStatus = defineOperation({
  name: "drafts.runStatus",
  summary:
    "Read the progress of the draft's background checks (grain, column meaning, measures, joins, query history, the trusted number).",
  scope: "project",
  capability: "deployment:publish",
  destructive: false,
  surfaces: { connectorScope: "build" },
  http: { method: "GET", path: "/projects/{project}/drafts/{draft}/run" },
  input: z.object(draftInput),
  output: z.object({ revision: z.number().int(), run: runShape.nullable() }),
  errors: ["DRAFT_NOT_FOUND", "DRAFT_READ_ONLY"],
  handler: async ({ project, actor }, input) => {
    const [store, runs, state] = await Promise.all([
      import("@/lib/semantic-draft/draft/store"),
      import("@/lib/semantic-draft/runs/store"),
      import("@/lib/semantic-draft/runs/state"),
    ]);
    return draftCall(async () => {
      // A read (GET, `readOnlyHint`): the stored draft, never created or claimed.
      const draft = await store.loadDraft(project, actor.userId, input.draft);
      const run = await runs.readRun(draft.projectId, draft.deploymentDraftId);
      return {
        revision: draft.revision,
        run: run ? state.runProgress(run, draft.schema) : null,
      };
    });
  },
});

export const draftsRun = defineOperation({
  name: "drafts.run",
  summary:
    "Start, resume or cancel the draft's background checks against ClickHouse. They run in batches; poll drafts_run_status, then read drafts_findings.",
  scope: "project",
  capability: "deployment:publish",
  destructive: false,
  surfaces: { connectorScope: "build" },
  http: { method: "POST", path: "/projects/{project}/drafts/{draft}/run" },
  input: z.object({
    ...draftInput,
    action: z.enum(["start", "resume", "cancel"]),
    expectedRevision: z.number().int().positive(),
    runId: uuid.optional().describe("Required to resume or cancel."),
  }),
  output: z.object({ revision: z.number().int(), run: runShape }),
  errors: [
    "DRAFT_NOT_FOUND",
    "DRAFT_READ_ONLY",
    "STALE_REVISION",
    "RUN_CONFLICT",
    "CONNECTION_NOT_SAVED",
  ],
  handler: async ({ project, actor }, input) => {
    const [store, runs, state] = await Promise.all([
      import("@/lib/semantic-draft/draft/store"),
      import("@/lib/semantic-draft/runs/store"),
      import("@/lib/semantic-draft/runs/state"),
    ]);
    return draftCall(async () => {
      const draft = await store.loadOrCreateDraft(project, actor.userId, input.draft);
      // Cancelling stops whatever runs, whichever revision the caller read.
      assertWorkingDraft(draft, input.action === "cancel" ? undefined : input.expectedRevision);
      if (input.action !== "start" && !input.runId) {
        throw new OperationError("INVALID_INPUT", "Pass the run's id to resume or cancel it.", [
          { path: "runId", message: "Required to resume or cancel." },
        ]);
      }
      // Loaded once the draft may run checks: it reads the connection and schedules the worker.
      const actions = await import("@/lib/semantic-draft/runs/actions");
      try {
        const run = await actions.actOnRun(
          draft,
          { userId: actor.userId, organizationId: actor.organizationId },
          input.action,
          input.runId,
        );
        return { revision: draft.revision, run: state.runProgress(run, draft.schema) };
      } catch (error) {
        if (error instanceof actions.RunConnectionMissingError) {
          throw new OperationError("CONNECTION_NOT_SAVED", "Save a ClickHouse connection first.");
        }
        if (error instanceof actions.RunNotCurrentError) {
          throw new OperationError("RUN_CONFLICT", "That isn't the draft's current run.");
        }
        // Never pass on database or ClickHouse errors: they may hold customer data.
        if (error instanceof runs.RunConflictError) {
          throw new OperationError("RUN_CONFLICT", error.message);
        }
        throw error;
      }
    });
  },
});
