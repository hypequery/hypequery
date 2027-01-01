import type { CustomerAccessMode } from "@/lib/customer-access/access-mode";
import { HYPEQUERY_CLI_UNATTENDED_COMMAND } from "@/lib/code/cli";

/**
 * Prompts a member pastes into their coding agent (Claude Code, Cursor…) to
 * do an onboarding step in their own repo. Each one names the exact change,
 * how to check it, and when to stop and ask rather than guess.
 */

/** A published dataset to start with, or a question when none is known yet. */
const startWith = (dataset: string | null) =>
  dataset ? `"${dataset}"` : "one of our datasets (ask me which)";

/** Connect a React app to the live release, for the chosen access mode. */
export function connectReactPrompt(input: {
  /** This instance's app origin, which the CLI signs in to. */
  appOrigin: string;
  customerOrigin: string;
  dataset: string | null;
  mode: CustomerAccessMode | null;
}): string {
  const { appOrigin, customerOrigin, dataset, mode } = input;
  if (mode === "backend")
    return connectServerPrompt({ customerOrigin, dataset, perCustomer: true });
  const token =
    mode === "minted"
      ? `getUserToken must call a POST /api/hypequery-token route you add on our server. That route checks who is signed in, then calls ${customerOrigin}/embed/tokens with process.env.HYPEQUERY_API_KEY and { subject, tenantId, permissionSet }, and returns the token. tenantId is the user's customer ID from the session on the server, never from the browser; if it isn't clear which field holds it, stop and ask me.`
      : mode === "jwt"
        ? "getUserToken returns our identity provider's token for the signed-in user (hypequery is set up to verify it)."
        : "Ask me whether our app uses its identity provider's JWTs or should mint hypequery tokens on our server before writing getUserToken.";
  return `Connect this React app to our hypequery datasets.

1. Install @hypequery/react and @tanstack/react-query.
2. Run \`${HYPEQUERY_CLI_UNATTENDED_COMMAND} generate:client --cloud --output src/hypequery-client.ts\` (run \`${HYPEQUERY_CLI_UNATTENDED_COMMAND} login --cloud-url ${appOrigin}\` first if it asks). Use this exact command: plain \`npx hypequery\` works only where the CLI is installed. Don't edit the generated file.
3. Create src/analytics.tsx: export useDataset from createAnalyticsHooks<ClientApi>() with no config, and an AnalyticsProvider that builds createHypequeryClient<ClientApi>({ baseUrl: clientBaseUrl, manifest: clientManifest, token: () => getUserToken() }) per signed-in user and renders <HypequeryProvider key={userId} client={client}>.
4. ${token}
5. Render AnalyticsProvider inside the sign-in boundary and replace one chart with useDataset on ${startWith(dataset)} to prove it works.
6. Add \`${HYPEQUERY_CLI_UNATTENDED_COMMAND} generate:client --cloud --output src/hypequery-client.ts --check\` to CI.
7. If the browser's requests are refused because of their origin, tell me to add our app's origin (for example http://localhost:3000) in hypequery under Settings › Customer access › Setup › Where your app runs.

Never put an API key (hqgw_) in browser code, and don't build a proxy route for queries.`;
}

/** Query the datasets from the app's server with an API key (REST). */
export function connectServerPrompt(input: {
  customerOrigin: string;
  dataset: string | null;
  /** Customer access is per customer, so each request names one. */
  perCustomer: boolean;
}): string {
  const { customerOrigin, dataset, perCustomer } = input;
  return `Query our hypequery datasets from this app's server.

1. Read the key from process.env.HYPEQUERY_API_KEY on the server only; never send it to the browser.
2. POST JSON to ${customerOrigin}<the dataset's path> (start with ${startWith(dataset)}), with Authorization: Bearer <key>${perCustomer ? " and x-hypequery-tenant-id set to the signed-in user's customer ID, taken from the session on the server" : ""}.
3. Add one server function for that dataset and a test, and show me the response${perCustomer ? " for one customer" : ""}.

${perCustomer ? "Stop and ask if you can't tell which customer a signed-in user belongs to." : "Stop and ask if you can't tell where server-only secrets are configured."}`;
}

/**
 * Add the team's MCP server to the repo, for the team's coding agents.
 * With `oauth`, the member connector's URL: each person signs in as themselves.
 *Without, one project's URL and a key read from HYPEQUERY_API_KEY.
 */
export function connectMcpPrompt(input: { mcp: string; oauth: boolean }): string {
  const { mcp, oauth } = input;
  return `Add our hypequery MCP server to this repo so the team's coding agents can query our data.

1. Add a "hypequery" server to .mcp.json at the repo root (.cursor/mcp.json for Cursor), keeping any servers already there: { "type": "http", "url": "${mcp}" }.
2. ${oauth ? "Add no key: each person signs in with their own hypequery account the first time their client connects (in Claude Code, run /mcp and choose hypequery)." : 'Authenticate with a key that has the mcp:invoke scope, read from the environment: headers { "Authorization": "Bearer ${HYPEQUERY_API_KEY}" }. Never commit the key itself.'}
3. Tell me how to check it works: the client should list hypequery's tools.`;
}

/** What Connect copies when no way is chosen yet: the facts, then ask which way. */
export function connectOverviewPrompt(input: {
  project: string;
  endpoint: string;
  mcp: string;
  /** A draft's name: only its saved revisions are served. */
  draft?: string;
  perCustomer: boolean;
}): string {
  const { project, endpoint, mcp, draft, perCustomer } = input;
  return `Help connect this app to hypequery.

Project: ${project}${draft ? `\nDraft: ${draft} (only its saved revisions are served)` : ""}
Datasets are served at: ${endpoint}
MCP server for our team (each person signs in with their hypequery account): ${mcp}

First ask me which of these I want, then do only that one:
- React: typed hooks in the browser, called with each signed-in user's token. Generate the client with \`${HYPEQUERY_CLI_UNATTENDED_COMMAND} generate:client --cloud\`; never hand-write routes, never put an API key in browser code, and don't build a proxy.
- Server: POST to ${endpoint}<dataset path> with Authorization: Bearer <key from process.env.HYPEQUERY_API_KEY>${perCustomer ? " and x-hypequery-tenant-id for the signed-in user's customer" : ""}.
- MCP: add the server URL above to the MCP client as a Streamable HTTP server ("type": "http") and sign in with OAuth when it asks.

Implement the smallest working integration and tell me which values I need to supply.`;
}
