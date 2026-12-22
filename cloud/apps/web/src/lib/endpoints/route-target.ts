import type { ProtocolDeploymentReleaseTarget } from "@hypequery/protocol";
import { PROTOCOL_TARGET_ENVIRONMENT } from "@/lib/projects/protocol-target";

/**
 * The protocol release target a live gateway URL names. The URL carries the
 * project's protocol name only; Core's protocol still wants a target token,
 * which is the app's one fixed value. Handlers validate it, so a malformed name
 * is their 404.
 */
export function liveGatewayTarget(protocolName: string): ProtocolDeploymentReleaseTarget {
  return { project: protocolName, environment: PROTOCOL_TARGET_ENVIRONMENT };
}

/** The live gateway's path for a project: `/api/gateway/{protocolName}`. */
export function liveGatewayPath(protocolName: string): string {
  return `/api/gateway/${encodeURIComponent(protocolName)}`;
}
