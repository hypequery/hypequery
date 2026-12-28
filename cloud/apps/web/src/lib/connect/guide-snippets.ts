import type { ConnectAccessMode } from "./react-setup";

/**
 * Connect's "Copy for your agent" prompts for the ways without their own
 * helper elsewhere: Python, the AI SDK and the chat embed. The full guides
 * are in the docs on hypequery.com.
 */

/** Whether the project's Customer access gives each user a token the browser can chat with. */
export function chatTokenSource(mode: ConnectAccessMode): "jwt" | "minted" | "unsupported" {
  if (mode === "jwt") return "jwt";
  if (mode === "minted") return "minted";
  // Server-only and team-only access give the browser no token of its own.
  return mode === null ? "minted" : "unsupported";
}

/** What to ask a coding agent to wire up the Python guide. */
export function pythonPrompt(input: { readonly origin: string; readonly perCustomer: boolean }) {
  return `Load data from hypequery into pandas in this Python project.

- Use requests (or httpx) to POST JSON to ${input.origin}<the dataset's path>, with "Authorization: Bearer <key>" read from the HYPEQUERY_API_KEY environment variable.${input.perCustomer ? '\n- Send "x-hypequery-tenant-id" with the customer\'s ID, taken from the server-side session, never from user input.' : ""}
- The body names measures, dimensions, filters, orderBy, limit and offset; the response's "data" is a list of rows: pass it to pd.DataFrame. When meta.pagination.hasMore is true, page with offset.
- Never print or commit the key.`;
}

/** What to ask a coding agent to wire up the chat embed. */
export function embedChatPrompt(input: {
  readonly origin: string;
  readonly source: "jwt" | "minted";
}) {
  return `Add hypequery's assistant to this app as a chat for each signed-in user.

- Token: ${input.source === "jwt" ? "the user's sign-in JWT, which hypequery accepts as configured in Settings › Customer access › Setup" : `a server route that POSTs { subject, tenantId, permissionSet } to ${input.origin}/embed/tokens with "Authorization: Bearer $HYPEQUERY_API_KEY" and returns { token, expiresAt }. Take subject and tenantId from the server-side session; mint again before expiresAt`}.
- Chat: from the browser, POST ${input.origin}/embed/threads to start a thread, then POST /embed/threads/{id}/messages with { text } and the token as a Bearer header. The reply streams as NDJSON: activity, text deltas, answer cards (title, dataset, query, chart), error and done.
- Render text as it streams. For an answer card, run its query against the dataset's endpoint with the same token and draw the chart it names.
- The app's origin must be in the allowed origins in Settings › Customer access › Setup.`;
}

/** What to ask a coding agent to wire up an AI SDK agent on hypequery's MCP server. */
export function aiSdkPrompt(mcpUrl: string) {
  return `Add an AI chat route to this app with the Vercel AI SDK that answers questions from hypequery.

- Install \`ai\` and \`@ai-sdk/mcp\`.
- In a server route, connect with \`createMCPClient\` from \`@ai-sdk/mcp\` over HTTP to ${mcpUrl}, sending \`Authorization: Bearer \${process.env.HYPEQUERY_API_KEY}\`.
- For a tenant-scoped dataset, also send \`x-hypequery-tenant-id\` from the signed-in user's customer in your server-side session. Never take it from chat text, tool arguments, a request body or a query string.
- Pass \`await client.tools()\` to \`streamText\`, let it take several steps (\`stopWhen\`), and close the client when the stream ends.
- Keep HYPEQUERY_API_KEY on the server only. Check the AI SDK docs for the version installed if an API differs.`;
}
