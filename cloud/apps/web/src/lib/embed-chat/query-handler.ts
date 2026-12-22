import type { ProtocolDeploymentReleaseTarget } from "@hypequery/protocol";
import { projectProtocolTarget, protocolNameOfTarget } from "@/lib/projects/protocol-target";
import { z } from "zod";
import { tileQuerySchema } from "@/lib/analyses/document";
import type { ActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import type { EmbedAuthentication } from "@/lib/embed-tokens/authenticate";
import { authenticateEndUserRequest, refuseEndUserRequest } from "@/lib/end-user-auth/request";
import { readBoundedBody, RequestBodyTooLargeError } from "@/lib/http/bounded-body";
import { datasetEndpointPath } from "./catalog";
import { gatewayQuery } from "./gateway-query";

const bodySchema = z
  .object({ dataset: z.string().min(1).max(128), query: tileQuerySchema })
  .strict();
const noStore = { "Cache-Control": "no-store" };
const error = (status: number, code: string, message: string) =>
  Response.json({ error: { code, message } }, { status, headers: noStore });

export interface EmbedQueryDependencies {
  readonly authenticate?: (
    request: Request,
    target: ProtocolDeploymentReleaseTarget,
  ) => Promise<EmbedAuthentication>;
  readonly readContract?: (
    target: ProtocolDeploymentReleaseTarget,
  ) => Promise<ActiveDeploymentContract | undefined>;
  readonly runQuery?: typeof gatewayQuery;
}

/**
 * Runs one query by dataset name for an answer card or analysis tile,
 * so the SDK needn't know endpoint paths. It resolves the dataset's endpoint
 * and runs it through the gateway as the end user; a dataset outside the
 * permission set answers like one that doesn't exist.
 */
export async function handleEmbedQueryRequest(
  request: Request,
  /** The live gateway target the URL names (`liveGatewayTarget`). */
  requestedTarget: ProtocolDeploymentReleaseTarget,
  dependencies: EmbedQueryDependencies = {},
): Promise<Response> {
  if (request.method !== "POST")
    return error(405, "HQ_CLOUD_METHOD_NOT_ALLOWED", "Use POST to run a query.");
  let target: ProtocolDeploymentReleaseTarget;
  try {
    const protocolName = protocolNameOfTarget(requestedTarget);
    if (protocolName === null) throw new Error("Not a project target.");
    target = projectProtocolTarget(protocolName);
  } catch {
    return error(404, "HQ_CLOUD_GATEWAY_NOT_FOUND", "Gateway resource not found.");
  }
  const endUser = await (dependencies.authenticate ?? authenticateEndUserRequest)(request, target);
  if (!endUser.ok) return refuseEndUserRequest(endUser, request);

  let parsed;
  try {
    parsed = bodySchema.safeParse(JSON.parse(await readBoundedBody(request, 64 * 1024)));
  } catch (cause) {
    return cause instanceof RequestBodyTooLargeError
      ? error(413, "HQ_CLOUD_SEMANTIC_BODY_TOO_LARGE", "The query is too large.")
      : error(400, "HQ_CLOUD_SEMANTIC_QUERY_INVALID", "Send a JSON body.");
  }
  if (!parsed.success)
    return error(400, "HQ_CLOUD_SEMANTIC_QUERY_INVALID", "Send a dataset and a query.");

  const readContract =
    dependencies.readContract ??
    (await import("@/lib/control-plane/active-contract")).readActiveDeploymentContract;
  const active = await readContract(target);
  const endpoint =
    active && Object.hasOwn(endUser.permissionSet.datasets, parsed.data.dataset)
      ? datasetEndpointPath(active.deployment, parsed.data.dataset)
      : null;
  if (!endpoint)
    return error(404, "HQ_CLOUD_GATEWAY_NOT_FOUND", "No dataset is published with that name.");
  return (dependencies.runQuery ?? gatewayQuery)(request, target, endpoint, parsed.data.query);
}
