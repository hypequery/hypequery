import type { CustomerAccessMode } from "@/lib/customer-access/access-mode";
import { HYPEQUERY_CLI_UNATTENDED_COMMAND } from "@/lib/code/cli";

/**
 * Prompts a member pastes into their coding agent (Claude Code, Cursor…) to
 * do an onboarding step in their own repo. Each one names the exact change,
 * how to check it, and when to stop and ask rather than guess.
 */

/** Scope one flagged dataset to each customer in code. */
export function scopeInCodePrompt(input: { dataset: string; column: string }): string {
  const { dataset, column } = input;
  return `Scope the hypequery dataset "${dataset}" so each customer only sees their own rows.

1. Find where the "${dataset}" dataset is defined (a dataset('${dataset}', …) call, usually imported by analytics/cloud.ts).
2. Add tenantKey: '${column}' to it. ${column} must be the column that says which customer a row belongs to; if it isn't, stop and ask me which column is.
3. Run \`${HYPEQUERY_CLI_UNATTENDED_COMMAND} deployment:build analytics/cloud.ts\` and fix any errors, then \`${HYPEQUERY_CLI_UNATTENDED_COMMAND} deploy analytics/cloud.ts\`.
4. Server code that queries "${dataset}" with an API key must now name the customer: send the x-hypequery-tenant-id header, or use a key bound to one customer. Update those calls and their tests.

Don't change any other dataset's access settings.`;
}

/**
 * Scope a dataset that has no customer column of its own: its rows belong to
 * customers through another dataset (e.g. topics → projects by project_id).
 */
export function scopeViaLinkPrompt(input: {
  dataset: string;
  key: string;
  via: string;
  customerColumn: string | null;
}): string {
  const { dataset, key, via } = input;
  const column = input.customerColumn ?? "the customer column";
  return `Scope the hypequery dataset "${dataset}" so each customer only sees their own rows.

"${dataset}" has no customer column of its own. Its rows belong to customers through "${via}" (matched on ${key}), which is scoped by ${column}.

1. Find where the "${dataset}" dataset is defined (a dataset('${dataset}', …) call, usually imported by analytics/cloud.ts).
2. Give it ${column}: point it at a table or view that carries ${column} for each row (joined from the "${via}" table on ${key}). If you can't tell how, stop and ask me.
3. Add tenantKey: '${column}' to it.
4. Run \`${HYPEQUERY_CLI_UNATTENDED_COMMAND} deployment:build analytics/cloud.ts\` and fix any errors, then \`${HYPEQUERY_CLI_UNATTENDED_COMMAND} deploy analytics/cloud.ts\`.
5. Server code that queries "${dataset}" with an API key must now name the customer: send the x-hypequery-tenant-id header, or use a key bound to one customer. Update those calls and their tests.

Don't change any other dataset's access settings.`;
}

/**
 * What a member asks hypequery's own assistant, for a model built in the app:
 * it runs in a draft, so there's no code to find and nothing to deploy.
 */
export function scopeInChatRequest(input: {
  dataset: string;
  column: string;
  /** Set when the dataset only belongs to customers through another one. */
  via: { dataset: string; customerColumn: string | null } | null;
}): string {
  const { dataset, column, via } = input;
  const goal = `Scope the "${dataset}" dataset so each customer only sees their own rows.`;
  const rest = "Don't change any other dataset's access.";
  if (via)
    return `${goal} It has no customer column of its own: its rows belong to customers through "${via.dataset}" (matched on ${column})${via.customerColumn ? `, which is scoped by ${via.customerColumn}` : ""}. If it can't be scoped that way, tell me what has to change in the table first. ${rest}`;
  return `${goal} Use ${column} as its tenant key, if that column says which customer a row belongs to; if it doesn't, ask me which one does. ${rest}`;
}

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
      ? `getUserToken must call a POST /api/hypequery-token route you add on our server. That route checks who is signed in, then calls ${customerOrigin}/embed/tokens with process.env.HYPEQUERY_API_KEY and { subject, tenantId, permissionSet }, and returns the token.`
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

/** What every Customer access prompt names: where the app calls, and one dataset to try. */
interface CustomerAccessPromptInput {
  /** The customer origin, e.g. https://acme-prod.hypequery.app. */
  readonly customerOrigin: string;
  /** A customer-scoped dataset and its endpoint path, when the release has one. */
  readonly dataset: { readonly name: string; readonly path: string } | null;
}

const tryQuery = ({ customerOrigin, dataset }: CustomerAccessPromptInput) =>
  dataset
    ? `POST ${customerOrigin}${dataset.path} (the "${dataset.name}" dataset)`
    : `a dataset endpoint under ${customerOrigin} (ask me which one)`;

/** The browser sends the user's existing identity provider token. */
export function jwtAccessPrompt(
  input: CustomerAccessPromptInput & {
    readonly provider: string;
    readonly issuer: string;
    readonly audience: string;
    readonly tenantClaim: string;
    /** One line that gets the signed-in user's token in this provider's SDK. */
    readonly getToken: string;
  },
): string {
  return `Make this app's signed-in users query hypequery as themselves, using their existing ${input.provider} token. hypequery reads the customer from the token, so each user only sees their own customer's rows.

hypequery accepts tokens that match exactly:
- issuer (iss): ${input.issuer}
- audience (aud): ${input.audience}
- customer claim: ${input.tenantClaim}

1. Find where the app gets the signed-in user's ${input.provider} token. Get it like this: ${input.getToken}
2. Check the token carries iss, aud and ${input.tenantClaim} with those values (decode one in a test or log its claims once, never in production). If ${input.tenantClaim} is missing or doesn't hold the customer's ID, stop and ask me how users map to customers; don't invent one. The claim must be set by our server or an admin-only setting; if a user could change it (for example user-editable metadata or a writable custom attribute), stop and tell me, because they could then read another customer's rows.
3. Send that token as "Authorization: Bearer <token>" from the browser to ${tryQuery(input)}. Requests go straight to ${input.customerOrigin}; no proxy and no hypequery API key are needed.
4. Verify: signed in as a user of one customer, the query returns only that customer's rows, and a request without the token is refused with 401.

Never put a hypequery server key (hqgw_…) in browser code or a public environment variable. If the browser call is refused with HQ_CLOUD_EMBED_ORIGIN_NOT_ALLOWED, tell me the origin so I can allow it in hypequery.`;
}

/** The member's backend mints short-lived hypequery tokens for its users. */
export function mintedAccessPrompt(
  input: CustomerAccessPromptInput & { readonly permissionSet: string },
): string {
  return `Add a server route that gives each signed-in user a short-lived hypequery token, so the browser queries hypequery as that user and only sees their customer's rows.

1. Store the hypequery server key as the server-only secret HYPEQUERY_API_KEY. I'll paste it into the secret store myself; if it isn't set, stop and ask me.
2. Add POST /api/hypequery-token (a Next.js route handler or Express route, matching this app). It requires a signed-in user, then calls POST ${input.customerOrigin}/embed/tokens with "Authorization: Bearer $HYPEQUERY_API_KEY" and the JSON body { "subject": <user id>, "tenantId": <the user's customer id>, "permissionSet": "${input.permissionSet}" }, and returns { token, expiresAt }.
3. Work out which field holds the user's customer (organisation, account, workspace…). If it isn't clear, stop and ask me; never let the browser choose the tenantId.
4. In the browser, fetch a token from /api/hypequery-token, refresh it before expiresAt (tokens last 10 minutes), and send it as "Authorization: Bearer <token>" to ${tryQuery(input)}.
5. Verify: the route returns 401 when signed out; signed in, the query returns only that user's customer's rows. Add a test for the route.

The server key must never reach browser code, a NEXT_PUBLIC_/VITE_ variable, logs, or the repo.`;
}

/** Only the member's backend calls hypequery, naming the customer per request. */
export function backendAccessPrompt(input: CustomerAccessPromptInput): string {
  return `Query hypequery from this app's server only, naming the customer on every request, so each customer only sees their own rows.

1. Store the hypequery key as the server-only secret HYPEQUERY_API_KEY. I'll paste it into the secret store myself; if it isn't set, stop and ask me.
2. Call ${tryQuery(input)} from server code with "Authorization: Bearer $HYPEQUERY_API_KEY" and "x-hypequery-tenant-id: <customer id>". Take the customer id from the signed-in user's session on the server, never from the browser's request body or query string. If it isn't clear which field holds it, stop and ask me.
3. Verify: a request with the header returns only that customer's rows, and one without it is refused for a customer-scoped dataset. Add a test that the header is always set from the session.

Never send the key to the browser, a NEXT_PUBLIC_/VITE_ variable, logs, or the repo.`;
}
