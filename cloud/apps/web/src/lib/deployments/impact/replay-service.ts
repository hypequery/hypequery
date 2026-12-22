import { REPLAY_LIMITS } from "./replay-model";
import type { ActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import type { ProtocolDeploymentReleaseTarget } from "@hypequery/protocol";
import { handleMemberExecuteRequest } from "@/lib/gateway/execute-handler";
import { compareReplayQueries, selectReplayQueries } from "./replay";
import { readBreakingUsageRows } from "../../request-logs/store";
import { diffContracts } from "@/lib/semantic-draft/review/diff";
import { datasetsToScan } from "./breaking-usage";

/** Reuse gateway admission, billing, logs and the member's live access for each invocation. */
export async function replayDraftUsage(input: {
  request: Request;
  projectId: string;
  target: ProtocolDeploymentReleaseTarget;
  draftId: string;
  published: ActiveDeploymentContract;
  draft: ActiveDeploymentContract;
  /**
   * The reviewer, already authenticated by the dashboard route or a registry
   * operation: each query runs as them through the gateway's member path.
   */
  member: { userId: string };
}) {
  const now = new Date();
  const history = await readBreakingUsageRows(input.projectId, {
    since: new Date(now.getTime() - 7 * 86_400_000),
    until: now,
    datasets: datasetsToScan(
      diffContracts(input.published.deployment, input.draft.deployment),
      input.published.deployment,
      true,
    ),
  });
  const queries = selectReplayQueries(history.rows.map((row) => row.requestBody));
  const signal = AbortSignal.any([
    input.request.signal,
    AbortSignal.timeout(REPLAY_LIMITS.durationMs),
  ]);
  return compareReplayQueries(
    queries,
    async (query, side, invocationSignal) => {
      const snapshot = side === "published" ? input.published : input.draft;
      const dataset = snapshot.deployment.datasets.find((item) => item.name === query.dataset);
      if (!dataset?.endpoint?.path)
        return Response.json({ error: "Dataset unavailable" }, { status: 404 });
      // Nothing of the original request is forwarded: no cookie, bearer or tenant.
      const request = new Request(input.request.url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(query),
        signal: invocationSignal,
      });
      const path = dataset.endpoint.path.split("/").filter(Boolean);
      const context = {
        target: input.target,
        readSnapshot: async () => snapshot,
        ...(side === "draft" ? { draftId: input.draftId } : {}),
      };
      // The member path re-checks live access and never takes a tenant.
      return handleMemberExecuteRequest(request, path, context, input.member);
    },
    signal,
  );
}
