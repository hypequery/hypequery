import { can } from "@/lib/organizations/capabilities";

/** Approving an MCP connection issues a runtime credential to the client. */
export function canApproveMcpConnection(role: string | undefined) {
  return can(role, "mcp:connect");
}
