import type { ProtocolDeploymentReleaseTarget } from "@hypequery/protocol";
import type { MessageUsage } from "@hypequery/embed/internal/protocol";
import { resolveEmbedLimits } from "@/lib/embed-access/schemas";
import type { EmbedLimits } from "@/lib/embed-access/types";
import type { EmbedAuthentication } from "@/lib/embed-tokens/authenticate";
import { authenticateEndUserRequest, refuseEndUserRequest } from "@/lib/end-user-auth/request";
import { projectProtocolTarget, protocolNameOfTarget } from "@/lib/projects/protocol-target";
import type * as UsageStore from "./usage-store";

const noStore = { "Cache-Control": "no-store" };
const error = (status: number, code: string, message: string) =>
  Response.json({ error: { code, message } }, { status, headers: noStore });

/**
 * What the embed shows about the end user's daily messages: their own
 * count against their limit, when the UTC day starts again, and whether their
 * tenant's shared limit is spent. The tenant's own count isn't shown: it
 * covers other people. Monthly token caps aren't here; a refusal
 * names those (`error.limit`).
 */
export function messageUsage(
  limits: Required<EmbedLimits>,
  counts: { readonly used: number; readonly tenantUsed: number },
  now: Date,
): MessageUsage {
  const tenantExhausted = counts.tenantUsed >= limits.messagesPerTenantPerDay;
  return {
    used: counts.used,
    limit: limits.messagesPerUserPerDay,
    remaining: tenantExhausted ? 0 : Math.max(0, limits.messagesPerUserPerDay - counts.used),
    resetsAt: new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1),
    ).toISOString(),
    tenantExhausted,
  };
}

export interface EmbedUsageDependencies {
  readonly authenticate?: (
    request: Request,
    target: ProtocolDeploymentReleaseTarget,
  ) => Promise<EmbedAuthentication>;
  readonly readPermissionSet?: (
    projectId: string,
    permissionSetId: string,
  ) => Promise<{ readonly limits: Partial<EmbedLimits> } | null>;
  readonly store?: Pick<typeof UsageStore, "messagesToday" | "tenantMessagesToday">;
  readonly now?: () => Date;
}

/**
 * `GET /embed/usage`: the end user's messages today against their
 * permission set's limit, when it resets, and whether their tenant's shared
 * limit is spent, so the embed can show the limit before it refuses.
 */
export async function handleEmbedUsageRequest(
  request: Request,
  /** The live gateway target the URL names (`liveGatewayTarget`). */
  requestedTarget: ProtocolDeploymentReleaseTarget,
  dependencies: EmbedUsageDependencies = {},
): Promise<Response> {
  if (request.method !== "GET")
    return error(405, "HQ_CLOUD_METHOD_NOT_ALLOWED", "Use GET to read usage.");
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
  const readPermissionSet =
    dependencies.readPermissionSet ??
    (async (projectId: string, permissionSetId: string) =>
      (await import("@/lib/embed-access/store")).readEmbedPermissionSet(
        projectId,
        permissionSetId,
      ));
  const permissionSet = await readPermissionSet(
    endUser.credential.projectId,
    endUser.permissionSet.id,
  );
  if (!permissionSet)
    return refuseEndUserRequest(
      {
        ok: false,
        reason: "tenant-forbidden",
        refusal: {
          code: "HQ_CLOUD_ACCESS_PERMISSION_SET_MISSING",
          projectId: endUser.credential.projectId,
          credentialId: endUser.credential.credentialId,
          tenantId: endUser.tenantId,
          subject: endUser.subject,
        },
      },
      request,
    );
  const store = dependencies.store ?? (await import("./usage-store"));
  const now = (dependencies.now ?? (() => new Date()))();
  const owner = {
    projectId: endUser.credential.projectId,
    tenantKey: endUser.tenantId,
    subject: endUser.subject,
  };
  const [used, tenantUsed] = await Promise.all([
    store.messagesToday(owner, now),
    store.tenantMessagesToday(owner, now),
  ]);
  return Response.json(
    { messages: messageUsage(resolveEmbedLimits(permissionSet.limits), { used, tenantUsed }, now) },
    { headers: noStore },
  );
}
