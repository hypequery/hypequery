/**
 * The scope a credential must carry to reach MCP at all.
 *
 * This is the gate on the endpoint, not on the data behind it. Which datasets
 * a principal may actually query is declared per dataset by the
 * deployment contract's endpoint policy, and enforced by
 * `@hypequery/deployment` when execution goes through it. A
 * credential minted for REST execution should not become an agent's key to the
 * whole semantic layer by accident, so reaching MCP is asked for explicitly.
 */
export const MCP_REQUIRED_SCOPE = "mcp:invoke";
