import { readSamplePolicy } from "@/lib/clickhouse/sample-policy-store";
import {
  readActiveDeploymentContract,
  type ActiveDeploymentContract,
} from "@/lib/control-plane/active-contract";
import {
  readDraftDeploymentContract,
  type DraftDeploymentContract,
} from "@/lib/control-plane/drafts";
import type { ProvisionedDeploymentTarget } from "@/lib/projects/provisioning";
import type { ToolContext } from "./tool-run";
import type { ChatMode } from "./chat-types";
import { loadDraft, loadOrCreateDraft, type SemanticDraft } from "@/lib/semantic-draft/draft/store";
import { queryClickHouse } from "@/lib/clickhouse/test-connection";

export type DraftSession = {
  readonly draft: SemanticDraft;
  readonly mode: Extract<ChatMode, { kind: "draft" }>;
  /** The draft's saved staging release, when it has one from chat. */
  readonly staging?: DraftDeploymentContract;
  readonly live: Promise<ActiveDeploymentContract | undefined>;
  /** What the draft tools read besides the draft: Production and bounded join probes. */
  readonly context: Pick<ToolContext, "readProduction" | "joinQuery">;
};

/**
 * Everything a draft's tools run against, for every caller: the dashboard's
 * assistant and the member connector. Opens the member's working copy
 * (creating it on first use) or the named draft. Callers refuse an archived
 * draft (`draft.archived`) in their own words.
 *
 * `create: false` is for a caller that only reads: it opens what is stored and
 * writes nothing, so a draft that isn't open yet is not found.
 */
export async function openDraftSession(input: {
  readonly target: ProvisionedDeploymentTarget;
  readonly organizationId: string;
  readonly userId: string;
  readonly draftId?: string;
  readonly approval: "ask" | "auto";
  readonly create?: boolean;
}): Promise<DraftSession> {
  const { target } = input;
  const draft = await (input.create === false ? loadDraft : loadOrCreateDraft)(
    target,
    input.userId,
    input.draftId,
  );
  const draftId = draft.deploymentDraftId;
  // The saved staging release, if any: run_query checks numbers on it as the member.
  const snapshot = await readDraftDeploymentContract(target.target.project, draftId);
  const staging =
    snapshot?.projectId === draft.projectId && snapshot.source === "chat" ? snapshot : undefined;
  let live = readActiveDeploymentContract(target.target);
  const mode: DraftSession["mode"] = {
    kind: "draft",
    conversation: (await live) ? "draft" : "setup",
    draftId,
    schema: draft.schema,
    onboardingResolutions: draft.onboardingResolutions,
    samplePolicy: await readSamplePolicy(target.project.id),
    ...(draft.schema.queryHistory
      ? {
          queryHistoryContext: await (
            await import("@/lib/semantic-draft/evidence/query-history")
          ).authorizedHistoryContext(input.organizationId, draft),
        }
      : {}),
    approval: input.approval,
    base: draft.contract,
    ...(staging ? { staging: staging.deployment } : {}),
  };
  return {
    draft,
    mode,
    ...(staging ? { staging } : {}),
    live,
    context: {
      readProduction: async () =>
        (await (live ??= readActiveDeploymentContract(target.target)))?.deployment ?? null,
      // check_join: credentials are read only when the model checks a join.
      joinQuery: async () => {
        const [{ getStoredClickHouseConnection }, { boundedJoinQuery }] = await Promise.all([
          import("@/lib/clickhouse/connection-store"),
          import("@hypequery/onboard-engine/join-candidate-runner"),
        ]);
        const credentials = await getStoredClickHouseConnection(target.target);
        if (!credentials) throw new Error("No ClickHouse connection is saved for this project.");
        return boundedJoinQuery(credentials, queryClickHouse);
      },
    },
  };
}
