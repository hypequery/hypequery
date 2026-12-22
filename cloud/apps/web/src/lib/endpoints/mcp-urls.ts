import { CONNECTOR_PATH } from "@/lib/endpoints/app-origin";
import { customerEndpointOrigin } from "@/lib/endpoints/customer-host";
import { liveGatewayPath } from "@/lib/endpoints/route-target";

/** One MCP URL a member can meet, with who it's for in plain words. */
export type McpServerUrl = {
  readonly url: string;
  readonly label: string;
  readonly summary: string;
};

/**
 * The three MCP URLs a project has (connect-get-started.md), from one place so
 * Connect, `projects.connectInfo` and the CLI's endpoints document agree:
 *
 * - `member`: the member connector, every project, signed in with OAuth by any
 * member. On `HYPEQUERY_APP_MCP_ORIGIN` when it is set, else on the
 *   the app's origin.
 * - `project`: one project's gateway on the app origin, for an API key with
 *   `mcp:invoke` or an Admin-approved OAuth client.
 * - `customers`: the customer origin, for the customer's own users.
 */
export type McpServerUrls = {
  readonly member: McpServerUrl;
  readonly project: McpServerUrl;
  readonly customers: McpServerUrl;
};

/** The member connector's URL: the app origin when configured, else the app's own `/mcp`. */
export function memberMcpUrl(cloudOrigin: string, appOrigin?: string): string {
  return new URL(CONNECTOR_PATH, appOrigin ?? cloudOrigin).toString();
}

export function mcpServerUrls(input: {
  /** The app origin, e.g. `https://hypequery.example.com` or `http://localhost:3000`. */
  readonly cloudOrigin: string;
  /** `appMcpOrigin()`, when the hypequery app has its own host. */
  readonly appOrigin?: string;
  readonly protocolName: string;
  readonly endpointSlug: string;
}): McpServerUrls {
  const cloud = new URL(input.cloudOrigin).origin;
  return {
    member: {
      url: memberMcpUrl(cloud, input.appOrigin),
      label: "Your MCP URL",
      summary:
        "Any member, every project. Sign in with your hypequery account; your role limits what the client can do.",
    },
    project: {
      url: `${cloud}${liveGatewayPath(input.protocolName)}/mcp`,
      label: "This project's MCP URL",
      summary:
        "One project, for an API key with the mcp:invoke scope, or an OAuth client an owner or admin approves.",
    },
    customers: {
      url: `${customerEndpointOrigin(input.endpointSlug)}/mcp`,
      label: "Your customers' MCP URL",
      summary:
        "Your customers' users, signed in through your app's login (Settings › Customer access › Setup).",
    },
  };
}
