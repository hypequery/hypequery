import type {
  ProtocolDeploymentContractAnyVersion,
  ProtocolDeploymentReleaseTarget,
} from "@hypequery/protocol";
import type { RequestLogOrigin } from "@/lib/request-logs/failure-detail";
import type { ActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import { queryOutcome, type QueryOutcome, type RunQuery } from "@/lib/analyses/run-query";
import { tenantScoped } from "@/lib/analyses/tenant-scoped";
import { isEventOperationBody } from "@/lib/analyses/run-event-analysis";

/**
 * Datasets a member can query from the app: every exposed dataset when they hold
 * `data:all-customers` (decision 0022), otherwise only those without a tenant.
 */
export function memberQueryableDatasets(
  deployment: ProtocolDeploymentContractAnyVersion,
  allCustomers: boolean,
) {
  return deployment.datasets
    .filter(
      (dataset) =>
        dataset.endpoint?.path && (allCustomers || !tenantScoped(deployment, String(dataset.name))),
    )
    .map((dataset) => String(dataset.name));
}

/**
 * Runs read-only semantic queries on Production as the member the calling
 * route already authenticated: through the gateway's member path,
 *which re-checks their live access to the target and applies
 * their role, limits, metering and request logs exactly as their own browser
 * would get. No cookie is forwarded and no tenant can be named. The live
 * contract is read once, on first use.
 */
export function memberRunQuery(input: {
  /**
   * The member's own request: its URL, trace and abort signal (unless a
   * query is given its own), never its cookie.
   */
  readonly request: Request;
  readonly member: { readonly userId: string };
  readonly target: ProtocolDeploymentReleaseTarget;
  /** A previously authorized saved draft snapshot; the gateway still checks the member's access. */
  readonly draftId?: string;
  /** The whole release, never one narrowed to the member: the gateway does that. */
  readonly readActive?: () => Promise<ActiveDeploymentContract | undefined>;
  /** The app screen asking, e.g. a dashboard tile; Logs names it. */
  readonly origin?: RequestLogOrigin;
  /**
   * A longer executor deadline, for work that loads in the background
   * (dashboard tiles). Chat and the API leave it unset and keep the
   * connection's own limit.
   */
  readonly timeoutMs?: number;
}): (dataset: string, query: unknown, signal?: AbortSignal) => ReturnType<RunQuery> {
  let active: Promise<ActiveDeploymentContract | undefined> | undefined;
  const readActive = () =>
    (active ??= input.readActive
      ? input.readActive()
      : import("@/lib/control-plane/active-contract").then((module) =>
          module.readActiveDeploymentContract(input.target),
        ));

  return async (dataset, query, signal?: AbortSignal): Promise<QueryOutcome> => {
    const snapshot = await readActive();
    const found = snapshot?.deployment.datasets.find(
      (candidate) => String(candidate.name) === dataset,
    );
    const path = found?.endpoint?.path;
    const unknown = {
      ok: false,
      status: 404,
      message: `There is no dataset named "${dataset}".`,
    } as const;
    if (!snapshot || !path) return unknown;
    // A tenant-scoped dataset is read across every customer (decision 0022). The
    // gateway checks the member holds `data:all-customers` and refuses otherwise.
    const allCustomers = tenantScoped(snapshot.deployment, dataset);
    const headers = new Headers({ "content-type": "application/json" });
    // Continue the caller's trace so the gateway invocation span joins it.
    const traceparent = input.request.headers.get("traceparent");
    if (traceparent) headers.set("traceparent", traceparent);
    const { handleMemberExecuteRequest } = await import("@/lib/gateway/execute-handler");
    const response = await handleMemberExecuteRequest(
      new Request(new URL(path, input.request.url), {
        method: "POST",
        headers,
        body: JSON.stringify(query),
        // A shared dashboard tile run outlives the request that started it (tile-cache).
        signal: signal ?? input.request.signal,
      }),
      path.split("/").filter(Boolean),
      {
        target: input.target,
        readSnapshot: async () => snapshot,
        ...(input.draftId ? { draftId: input.draftId } : {}),
        // AN-V3: a funnel or retention runs on the dataset's events route.
        ...(isEventOperationBody(query) ? { operation: "events" as const } : {}),
        ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
      },
      { userId: input.member.userId },
      {
        ...(allCustomers ? { customers: "all" as const } : {}),
        ...(input.origin ? { origin: input.origin } : {}),
      },
    );
    // Closed to this member (`lib/dataset-access`): the same answer as a dataset that isn't there.
    if (response.status === 404) return unknown;
    return queryOutcome(response);
  };
}
