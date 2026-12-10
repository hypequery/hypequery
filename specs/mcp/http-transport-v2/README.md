# MCP HTTP transport fixture v2

Shared cases for the self-hosted Streamable HTTP MCP servers in
`@hypequery/mcp` (`createMCPHttpHandler`) and `hypequery.mcp`
(`create_mcp_asgi_app`). Both test suites replay every case in
[`cases.json`](./cases.json) against their server and must produce the same
statuses, headers and results.

v2 replaces [v1](../http-transport-v1/README.md): the servers keep no sessions.
They serve MCP **2026-07-28**, where each request carries its protocol version
and client capabilities in `params._meta` and names its method in the
`Mcp-Method` header, and they serve 2025-era clients statelessly: `initialize`
is answered without an `Mcp-Session-Id`, and later requests need none.

The fixture pins the HTTP and authorization layer only. Tool results are pinned
elsewhere (`bridge-manifests-v1.json`), so the harness behind each server may
serve any executor.

## Profiles

| Profile | Credential | OAuth metadata |
| --- | --- | --- |
| `static` | One static key, sent as `Authorization: Bearer <key>` | None |
| `oauth` | HS256 JWT verified by the language's existing serve JWT code, with issuer and audience checks; `org_id` is the tenant | RFC 9728 document for `https://mcp.example.test/mcp` |

In TypeScript the `oauth` profile adapts `createJwtStrategy` from
`@hypequery/serve`. In Python it runs an `Api` authenticated by
`jwt_strategy`, so the MCP server reuses the API's own authentication and
tenant resolution. The secret exists only for these tests.

## Order of checks

Every request goes through the same steps, and the first failure answers:

1. **Host** (DNS-rebinding protection). The `Host` header's name, ignoring any
   port, must be in `allowedHosts`, or the answer is `421`.
2. **Route.** `GET /.well-known/oauth-protected-resource` plus the resource's
   path serves the metadata when OAuth is configured. Any path other than the
   MCP path is `404`.
3. **Origin.** A request from a browser page must come from `allowedOrigins`,
   or the answer is `403`. MCP clients send no `Origin` and are unaffected. A
   **preflight** (`OPTIONS` from an allowed origin) carries no credential, so it
   is answered here with `204` and the `Access-Control-Allow-*` headers, before
   authentication. `OPTIONS` without an `Origin` is `405`.
4. **Credential**, on every request. No Bearer credential is `401` with a
   challenge naming no error. A rejected credential is `401` with
   `error="invalid_token"`. A principal missing a required scope is `403` with
   `error="insufficient_scope"` and the scopes it needs. With OAuth configured,
   each challenge carries `resource_metadata`.
5. **Serve.** Only `POST` is served; `GET` and `DELETE` are `405`, because there
   is no standing stream and no session. The SDK answers the request. A request
   that lists or calls tools or prompts gets an executor for its principal;
   `initialize`, `server/discover` and notifications do not. A leftover
   `Mcp-Session-Id` from a stateful server is ignored. On 2026-07-28,
   `tools/list` and `prompts/list` results carry `ttlMs` (0 by default) and
   `cacheScope: "private"`; 2025-era results carry neither.

Every response to an allowed origin, refusals and metadata included, carries
`Access-Control-Allow-Origin` and `Access-Control-Expose-Headers:
www-authenticate`, so a page can read the OAuth challenge. Preflights allow
`POST, OPTIONS` and the headers `authorization, content-type, accept,
mcp-protocol-version, mcp-method, mcp-name` (plus any credential header the
server reads). Credentials travel in a header, never a cookie, so
`Access-Control-Allow-Credentials` is never sent.

Error challenges never carry `error_description`, so a refusal does not reveal
why a token failed beyond its class.

## Case format

Each case names a profile and runs its `steps` in order against one fresh
server. A step's `request` has `method`, `path`, `headers` and an optional JSON
`body`. `expect.status` must match exactly. `expect.headers` values must match
exactly, with names compared case-insensitively. `expect.absentHeaders` names
headers the response must not carry. `expect.json` must equal the response body
parsed as JSON. `expect.result` is a subset the JSON-RPC `result` must contain
(the body may be JSON or a single-event SSE stream), and `expect.resultLacks`
names keys it must not have.

Regenerate deliberately and review the diff: these cases are what an MCP
client meets at the door of either server.
