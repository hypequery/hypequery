import { z } from "zod";

import { defineOperation } from "./define";
import { OperationError } from "./errors";
import { agentLedgerEntrySchema } from "./utils/agent-evidence";
import { draftInput, draftOf } from "./utils/drafts";

/**
 * The rest of review over the connector: a draft's evidence ledger,
 * vetted for the provider boundary, and replaying recent queries against its
 * saved release. Neither changes the draft, so code-owned projects can use
 * them too (decision 0020). Replay runs metered queries on the customer's
 * warehouse, so it is a POST: a write-scoped grant, never a read-only tool.
 */

export const draftsEvidence = defineOperation({
  name: "drafts.evidence",
  summary:
    "Read a draft's evidence ledger: what discovery found, the checks run, the user's decisions and confirmations, each with its confidence, status and what it applies to. Proof stays with the customer, and sample values the sample policy withholds are cut out and marked.",
  scope: "project",
  capability: "deployment:publish",
  destructive: false,
  http: { method: "GET", path: "/projects/{project}/drafts/{draft}/evidence" },
  input: z.object(draftInput),
  output: z.object({
    revision: z.number().int().nullable().describe("null for a draft with no working model."),
    samplePolicy: z.enum(["all", "detected", "none"]),
    entries: z.array(agentLedgerEntrySchema),
    omitted: z
      .number()
      .int()
      .describe(
        "Entries left out entirely: superseded and stale ones, and any of a kind not yet cleared for the model.",
      ),
  }),
  errors: ["DRAFT_NOT_FOUND"],
  handler: async (context, input) => {
    const resource = await draftOf(context, input.draft);
    const projectId = resource.target.project.id;
    const [{ readDraft }, { readDraftLedger }, { readSamplePolicy }, { agentLedger }] =
      await Promise.all([
        import("@/lib/semantic-draft/draft/draft-record"),
        import("@/lib/semantic-draft/evidence/ledger-store"),
        import("@/lib/clickhouse/sample-policy-store"),
        import("./utils/agent-evidence"),
      ]);
    // The ledger first, the schema after: entries are only ever added, so the
    // schema the values are cut by is never older than an entry it reads.
    const entries = await readDraftLedger(projectId, input.draft);
    const [draft, policy] = await Promise.all([
      readDraft(projectId, input.draft),
      readSamplePolicy(projectId),
    ]);
    // A code draft has no working model, so no evidence was recorded on it.
    if (!draft) return { revision: null, samplePolicy: policy.mode, entries: [], omitted: 0 };
    const ledger = agentLedger(entries, draft.schema, policy);
    return { revision: draft.revision, samplePolicy: policy.mode, ...ledger };
  },
});

const side = z.object({
  status: z.number().int().nullable().describe("The HTTP status; null when it didn't run."),
  rows: z.number().int().nullable(),
});

export const draftsReplay = defineOperation({
  name: "drafts.replay",
  summary:
    "Replay a few of the last week's queries on the datasets a saved draft changes, against Production and the draft, and say whether each answer is the same. Only statuses, row counts and outcomes are returned, never rows.",
  scope: "project",
  capability: "deployment:publish",
  destructive: false,
  http: { method: "POST", path: "/projects/{project}/drafts/{draft}/replay" },
  input: z.object({
    ...draftInput,
    releaseIdentity: z
      .string()
      .min(1)
      .max(128)
      .describe("The saved release you reviewed (releaseIdentity from drafts_impact)."),
    publishedRevision: z
      .string()
      .min(1)
      .max(128)
      .describe("The Production it was compared with (publishedRevision from drafts_impact)."),
  }),
  output: z.object({
    replay: z.object({
      results: z.array(
        z.object({
          dataset: z.string(),
          published: side,
          draft: side,
          outcome: z
            .enum(["same", "different", "truncated", "not-compared"])
            .describe("truncated: a full page may be any subset of the result, so not compared."),
        }),
      ),
      selected: z.number().int().describe("Queries chosen to replay."),
      stopped: z.boolean().describe("The time limit stopped the replay early."),
    }),
  }),
  errors: ["DRAFT_NOT_FOUND", "DRAFT_NOT_READY", "RELEASE_MOVED"],
  handler: async (context, input) => {
    const resource = await draftOf(context, input.draft);
    const { replayNamedDraft } = await import("@/lib/deployments/impact/named-draft-replay");
    const outcome = await replayNamedDraft({
      // The connector has no request of its own; the replay has its own deadline.
      request: context.request ?? new Request(new URL("/", context.origin)),
      resource,
      draftId: input.draft,
      publishedRevision: input.publishedRevision,
      releaseIdentity: input.releaseIdentity,
      // Through the gateway as this member, with their live access to the project.
      member: { userId: context.actor.userId },
    });
    if (outcome.status === "not-saved") {
      throw new OperationError(
        "DRAFT_NOT_READY",
        "The draft has no saved release to compare; save it first (drafts.save).",
      );
    }
    if (outcome.status === "moved") {
      throw new OperationError(
        "RELEASE_MOVED",
        "The draft's saved release or Production changed; read drafts.impact again.",
      );
    }
    return { replay: { ...outcome.replay, results: [...outcome.replay.results] } };
  },
});
