import type { ProtocolDeploymentReleaseTarget } from "@hypequery/protocol";
import { customerEndpointOrigin, endpointSlugFromHost } from "@/lib/endpoints/customer-host";
import { projectProtocolTarget } from "@/lib/projects/protocol-target";

/** The live MCP endpoint, addressed by the project's protocol name alone. */
const MCP_RESOURCE_PATH = /^\/api\/gateway\/([^/]+)\/mcp$/;
const DRAFT_MCP_RESOURCE_PATH =
  /^\/api\/gateway\/([^/]+)\/draft\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/mcp$/;

export type ParsedMcpResource =
  | { readonly resource: string; readonly target: ProtocolDeploymentReleaseTarget }
  /** A draft's staging endpoint; the caller resolves the draft to its project's target. */
  | { readonly resource: string; readonly project: string; readonly draftId: string };

/**
 * The deployment target an OAuth `resource` parameter (RFC 8707) names.
 *
 * A token is only ever issued for one hosted MCP endpoint on this origin, and
 * the credential it becomes is bound to that endpoint's target, so a token for
 * one endpoint cannot be replayed against another.
 */
export function parseMcpResource(
  resource: string,
  canonicalOrigin: string,
): ParsedMcpResource | null {
  let url: URL;
  let origin: string;
  try {
    url = new URL(resource);
    origin = new URL(canonicalOrigin).origin;
  } catch {
    return null;
  }
  if (url.origin !== origin || url.search || url.hash || url.username || url.password) {
    return null;
  }
  const draft = DRAFT_MCP_RESOURCE_PATH.exec(url.pathname);
  if (draft) {
    try {
      const project = decodeURIComponent(draft[1]!);
      projectProtocolTarget(project);
      return { resource: url.toString(), project, draftId: draft[2]! };
    } catch {
      return null;
    }
  }
  const match = MCP_RESOURCE_PATH.exec(url.pathname);
  if (!match) return null;
  let target: ProtocolDeploymentReleaseTarget;
  try {
    target = projectProtocolTarget(decodeURIComponent(match[1]!));
  } catch {
    return null;
  }
  return { resource: url.toString(), target };
}

/** Whether a path is a draft's MCP endpoint, whose tokens name the draft and not the live endpoint. */
export const isDraftMcpPath = (pathname: string) => DRAFT_MCP_RESOURCE_PATH.test(pathname);

/** Resolve customer-host resources against the project row before issuing a token. */
export async function resolveMcpResource(
  resource: string,
  canonicalOrigin: string,
  lookup: (slug: string) => Promise<ProtocolDeploymentReleaseTarget | null> = async (slug) =>
    (await import("@/lib/endpoints/customer-target")).targetForEndpointSlug(slug),
) {
  const legacy = parseMcpResource(resource, canonicalOrigin);
  if (legacy) {
    if ("target" in legacy) return legacy;
    const draft = await (
      await import("@/lib/control-plane/drafts")
    ).readDraftDeploymentContract(legacy.project, legacy.draftId);
    return draft ? { resource: legacy.resource, target: draft.target } : null;
  }
  let url: URL;
  try {
    url = new URL(resource);
  } catch {
    return null;
  }
  if (url.pathname !== "/mcp" || url.search || url.hash || url.username || url.password) {
    return null;
  }
  const slug = endpointSlugFromHost(url.host);
  // The scheme and port are the customer domain's own: https and none on our
  // hosted deployment, whatever a self-hosted instance configured elsewhere.
  if (!slug || url.origin !== customerEndpointOrigin(slug)) return null;
  const target = await lookup(slug);
  return target ? { resource: url.toString(), target } : null;
}
