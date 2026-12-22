import type { ProtocolDeploymentReleaseTarget } from "@hypequery/protocol";
import type { AnyContract } from "@/lib/contracts";
import { appMcpOrigin } from "@/lib/endpoints/app-origin";
import { mcpServerUrls, type McpServerUrls } from "@/lib/endpoints/mcp-urls";
import { createCloudGatewayRegistry } from "./gateway-contract";
import { customerEndpointOrigin } from "./customer-host";
import { isReservedCustomerPath } from "./customer-paths";
import { liveGatewayPath } from "./route-target";

/**
 * Where a deployed target is served, for the CLI to print after `deploy`.
 *
 * The app owns this layout rather than the CLI, so moving to customer hostnames
 * (decision 0007) changes one function here instead of every released CLI. It
 * carries URLs and dataset names only: no credential, and nothing a caller
 * could not read from the registry with a runtime key.
 */
export type HostedEndpoints = {
  readonly kind: "hypequery-hosted-endpoints";
  readonly version: 1;
  readonly target: ProtocolDeploymentReleaseTarget;
  /** False until a release is live; the URLs are still where it will be served. */
  readonly active: boolean;
  readonly rest: {
    readonly baseUrl: string;
    readonly datasets: readonly {
      readonly name: string;
      readonly method: "POST";
      readonly url: string;
    }[];
  };
  /** The customer origin's MCP URL; kept for released CLIs. `mcpServers` names all three. */
  readonly mcp: { readonly url: string };
  /** Every MCP URL, labelled, as Connect shows them. */
  readonly mcpServers: McpServerUrls;
  readonly registry: { readonly url: string };
  /** The live release's client contract, for `hypequery generate:client --cloud`. */
  readonly clientContract: { readonly url: string };
};

export function createHostedEndpoints(input: {
  readonly origin: string;
  readonly endpointSlug: string;
  readonly target: ProtocolDeploymentReleaseTarget;
  readonly deployment?: AnyContract;
  /** The hypequery app's own origin; `HYPEQUERY_APP_MCP_ORIGIN` when omitted. */
  readonly appOrigin?: string;
}): HostedEndpoints {
  const origin = new URL(input.origin).origin;
  const customerOrigin = customerEndpointOrigin(input.endpointSlug);
  const registry = createCloudGatewayRegistry({
    target: input.target,
    deployment: input.deployment,
    executionAvailable: true,
  });
  // Live URLs name the project alone.
  const gateway = `${origin}${liveGatewayPath(input.target.project)}`;
  // Keep one REST base for clients that append published paths themselves.
  // Compatibility routes preserve datasets whose paths collide with MCP.
  const baseUrl = registry.endpoints.some((endpoint) => isReservedCustomerPath(endpoint.path))
    ? `${gateway}/execute`
    : customerOrigin;
  return {
    kind: "hypequery-hosted-endpoints",
    version: 1,
    target: { project: input.target.project, environment: input.target.environment },
    active: input.deployment !== undefined,
    rest: {
      baseUrl,
      datasets: registry.endpoints.map((endpoint) => ({
        name: endpoint.name,
        method: endpoint.method,
        url: `${baseUrl}${endpoint.path}`,
      })),
    },
    mcp: { url: `${customerOrigin}/mcp` },
    mcpServers: mcpServerUrls({
      cloudOrigin: origin,
      appOrigin: "appOrigin" in input ? input.appOrigin : appMcpOrigin(),
      protocolName: input.target.project,
      endpointSlug: input.endpointSlug,
    }),
    registry: { url: `${gateway}/registry` },
    clientContract: {
      url: `${origin}/v1/deployments/targets/${encodeURIComponent(input.target.project)}/client-contract`,
    },
  };
}
