import { randomUUID } from "node:crypto";
import type {
  CloudSemanticCompilation,
  CloudSemanticCompileResponse,
} from "@hypequery-app/execution-contract";
import {
  validateProtocolDeploymentReleaseTarget,
  type ProtocolDeploymentReleaseTarget,
} from "@hypequery/protocol";
import type { ActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import type { CloudDeploymentTargetAccess } from "@/lib/control-plane/access";
import type { ExecutorClientDependencies } from "@/lib/execution/executor-client";
import { ExecutorNotConfiguredError } from "@/lib/execution/executor-destination";
import { can } from "@/lib/organizations/capabilities";
import { operationFrom } from "./dataset-dispatch";
import { refusedQueryFields } from "./request-fields";
import { memberDatasetAccess, type DatasetAccess } from "@/lib/dataset-access/member";
import { memberCaller } from "./rest-callers";
import { semanticEnvelope } from "./semantic-envelope";
import { semanticFailureHttpStatus } from "./semantic-failure-status";

export type MemberCompileOutcome =
  | { readonly ok: true; readonly compilation: CloudSemanticCompilation }
  | { readonly ok: false; readonly status: number; readonly message: string };

export interface MemberCompileDependencies {
  readonly resolveAccess?: (
    userId: string,
    target: ProtocolDeploymentReleaseTarget,
  ) => Promise<CloudDeploymentTargetAccess | undefined>;
  readonly readSnapshot?: (
    target: ProtocolDeploymentReleaseTarget,
  ) => Promise<ActiveDeploymentContract | undefined>;
  readonly datasetAccess?: typeof memberDatasetAccess;
  readonly compile?: (
    input: Parameters<
      typeof import("@/lib/execution/executor-client").compileWithExecutionService
    >[0],
    dependencies?: ExecutorClientDependencies,
  ) => Promise<CloudSemanticCompileResponse>;
}

/**
 * The SQL one dataset query runs on Production for a member who may see
 * it (`query:view-sql`, decision 0031), compiled by the executor through the
 * same data plane an execution goes through. The envelope is exactly the
 * member path's (`handleMemberExecuteRequest`): their live role as the
 * principal, every customer of a tenant-scoped dataset only with
 * `data:all-customers`, the datasets their groups leave open, no tenant or
 * constraints. Nothing runs, so nothing is metered or logged as a query.
 */
export async function compileMemberQuery(
  input: {
    readonly member: { readonly userId: string };
    readonly target: ProtocolDeploymentReleaseTarget;
    readonly dataset: string;
    /** The dataset route's body, as `memberRunQuery` sends it. */
    readonly query: unknown;
    readonly traceparent?: string;
    readonly signal?: AbortSignal;
  },
  dependencies: MemberCompileDependencies = {},
): Promise<MemberCompileOutcome> {
  let target: ProtocolDeploymentReleaseTarget;
  try {
    target = validateProtocolDeploymentReleaseTarget(input.target);
  } catch {
    return { ok: false, status: 404, message: "No dataset is published here." };
  }
  const access = await (
    dependencies.resolveAccess ??
    (async (userId, at) =>
      (await import("@/lib/control-plane/access")).resolveDeploymentTargetAccess(
        { kind: "session", userId },
        at,
      ))
  )(input.member.userId, target);
  if (!access) return { ok: false, status: 404, message: "No dataset is published here." };
  // Rechecked here on the live role, whatever the calling route checked.
  if (!can(access.role, "query:view-sql"))
    return { ok: false, status: 403, message: "Your role can't see a query's SQL." };

  const snapshot = await (
    dependencies.readSnapshot ??
    (await import("@/lib/control-plane/active-contract")).readActiveDeploymentContract
  )(target);
  const datasetAccess: DatasetAccess | undefined =
    snapshot &&
    (await (dependencies.datasetAccess ?? memberDatasetAccess)(
      { projectId: access.projectId, userId: input.member.userId },
      snapshot.deployment,
    ));
  const dataset = snapshot?.deployment.datasets.find(
    (candidate) =>
      String(candidate.name) === input.dataset &&
      candidate.endpoint?.path &&
      !datasetAccess?.closed.has(input.dataset),
  );
  if (!snapshot || !datasetAccess || !dataset)
    return { ok: false, status: 404, message: `There is no dataset named "${input.dataset}".` };
  // A tenant-scoped dataset is read across every customer, as `memberRunQuery` asks.
  const allCustomers =
    dataset.tenant.kind === "required" || dataset.endpoint?.tenant.kind === "required";
  if (allCustomers && !can(access.role, "data:all-customers"))
    return { ok: false, status: 403, message: "Your role can't see every customer's data." };
  if (refusedQueryFields(input.query, "rest", String(dataset.name)).length > 0)
    return { ok: false, status: 400, message: "The semantic query is invalid." };

  let envelope;
  try {
    envelope = semanticEnvelope({
      requestId: randomUUID(),
      projectId: access.projectId,
      activationRevision: snapshot.activationRevision,
      principal: memberCaller(input.member.userId, access).principal,
      allCustomers,
      datasetAccess,
      constraints: [],
      operation: operationFrom(dataset, input.query),
    });
  } catch {
    return { ok: false, status: 400, message: "The semantic query is invalid." };
  }

  const compile =
    dependencies.compile ??
    (await import("@/lib/execution/executor-client")).compileWithExecutionService;
  let result: CloudSemanticCompileResponse;
  try {
    result = await compile({
      request: envelope,
      ...(input.traceparent ? { traceparent: input.traceparent } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
    });
  } catch (error) {
    if (error instanceof ExecutorNotConfiguredError)
      return { ok: false, status: 503, message: "No execution service is configured yet." };
    throw error;
  }
  if (result.ok) return { ok: true, compilation: result.compilation };
  return {
    ok: false,
    status: semanticFailureHttpStatus(result.failure),
    message: result.failure.message,
  };
}
