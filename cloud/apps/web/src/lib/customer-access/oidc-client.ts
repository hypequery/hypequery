import type { z } from "zod";

import { customerEndpointOrigin } from "@/lib/endpoints/customer-host";
import { CUSTOMER_MCP_PATH, CUSTOMER_OAUTH_PATHS } from "@/lib/endpoints/customer-paths";
import { endpointSlugForProject } from "@/lib/endpoints/customer-target";
import { publicHttpsGet } from "@/lib/http/public-https-get";
import type { embedOidcClientInputSchema } from "@/lib/tenant-mcp/oidc-client-schemas";
import { saveEmbedOidcClient } from "@/lib/tenant-mcp/oidc-client-store";
import {
  OIDC_DISCOVERY_PROBLEMS,
  oidcDiscoveryUrl,
  parseOidcDiscovery,
} from "@/lib/tenant-mcp/oidc-discovery";

/**
 * Customer access changes for every caller: the Customer access page and the
 * operation registry. It returns an outcome the caller turns into
 * its own response; the checks and side effects live here once.
 */

const MAX_DISCOVERY_BYTES = 64 * 1024;
const DISCOVERY_TIMEOUT_MS = 3_000;

/** The URLs a member registers with their provider, and gives their customers. */
export async function oidcAddresses(projectId: string) {
  const slug = await endpointSlugForProject(projectId);
  if (!slug) return null;
  const origin = customerEndpointOrigin(slug);
  return {
    redirectUri: `${origin}${CUSTOMER_OAUTH_PATHS.callback}`,
    mcpUrl: `${origin}${CUSTOMER_MCP_PATH}`,
  };
}

export type OidcOutcome =
  | { readonly status: "saved"; readonly client: unknown }
  | { readonly status: "discovery-unreadable" }
  | { readonly status: "discovery-invalid"; readonly message: string }
  | { readonly status: "exists" }
  | { readonly status: "stale" }
  | { readonly status: "secret-required" }
  | { readonly status: "not-configured" };

/** Creates OIDC sign-in for customers' MCP users after reading the issuer's discovery document. */
export async function saveOidcClient(
  projectId: string,
  input: z.output<typeof embedOidcClientInputSchema>,
  userId: string,
): Promise<OidcOutcome> {
  let provider;
  try {
    provider = parseOidcDiscovery(
      JSON.parse(
        await publicHttpsGet(oidcDiscoveryUrl(input.issuer), {
          maxBytes: MAX_DISCOVERY_BYTES,
          timeoutMs: DISCOVERY_TIMEOUT_MS,
        }),
      ),
      input.issuer,
    );
  } catch {
    return { status: "discovery-unreadable" };
  }
  if (typeof provider === "string") {
    return { status: "discovery-invalid", message: OIDC_DISCOVERY_PROBLEMS[provider] };
  }
  const saved = await saveEmbedOidcClient(projectId, input, provider, userId);
  if (saved === "exists" || saved === "stale" || saved === "secret-required") {
    return { status: saved };
  }
  if (saved === null) return { status: "not-configured" };
  return { status: "saved", client: saved };
}
