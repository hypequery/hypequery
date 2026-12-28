# Embed origins

Each project lists the origins its embeds run on. The
list decides two things: which browsers may call the end-user API, and which
pages may frame the hosted embed.

## Settings

| Method and path | Does |
| --- | --- |
| `GET /api/embed/settings` | The project's settings: `allowedOrigins`, `revision` (0 before any save), `updatedAt`. Needs `embed:view` |
| `PUT /api/embed/settings` `{ allowedOrigins, expectedRevision }` | Replaces the list; `409` if someone saved since; `400` names entries that aren't origins. Needs `embed:manage` and `credentials:manage` (origins widen where tokens work), same-origin |

An origin is a scheme and host, with a port when it isn't the default:
`https://app.acme.com`, `https://app.acme.com:8443`, or a subdomain wildcard
`https://*.acme.com` (subdomains only). A wildcard can't cover a public suffix
from the Public Suffix List, including platform suffixes (`*.co.uk`,
`*.vercel.app`, `*.github.io`), an IP or a local host: use the registrable
name, like `https://*.acme.vercel.app`. https only, except local hosts
(`http://localhost:3000`, `http://127.0.0.1:5173`, `http://app.localhost`); no
IPv6 literals, which CSP can't name. Unicode hosts are given in their punycode
(`xn--`) form, as browsers send them. No paths, credentials or queries. Up to
25 per project; entries are stored lowercase, without default ports,
deduplicated.

## End-user API: CORS

On the customer domain, `/embed/threads/*`, `/embed/dashboards/*` (including
`POST /embed/dashboards/{dashboardId}/tiles/{tileId}/query`, a saved tile run on
the server), `/embed/query`, `POST /embed/tiles/query` (a draft tile run on
the server), `/embed/catalog` and `/embed/usage` apply the list:

- A request without an `Origin` header (a server) is unaffected, and never
  waits on the list.
- Preflights are answered for any well-formed origin: `GET, POST, PUT,
  DELETE`, `Authorization` and `Content-Type` plus any requested
  `x-hypequery-tenant-id`, `traceparent`, `tracestate`, `sentry-trace` or
  `baggage`, cached 10 minutes. The decision is made on the request itself.
- A listed origin, or the app's own origin (the hosted embed), gets
  `Access-Control-Allow-Origin` with its origin, `Vary: Origin`, and
  `Retry-After` exposed. No credentials: tokens travel in `Authorization`,
  never cookies.
- Any other origin gets `403 HQ_CLOUD_EMBED_ORIGIN_NOT_ALLOWED` before
  anything runs, readable by that origin so the SDK can say why. A `null` or
  malformed origin gets the same 403, unreadable.

Dataset queries on the customer domain (`execute`) never answer cross-origin,
whatever the token; the SDK's queries go through `/embed/query`, or the two
tile routes above, which run each of a tile's queries through the gateway as
the end user.

`/embed/tokens` and `/embed/tenants` are server-to-server and don't use the
list. CORS isn't what keeps tokens safe (a token works from any server); it
keeps other sites' pages from using one in a browser.

## Hosted embed: framing

`/embed/{endpointSlug}/…` on the app host is the hosted embed. Its
enforced CSP allows framing by exactly the project's listed origins
(`frame-ancestors`), and by nothing when it lists none, the endpoint is
unknown, or the list can't be read (the failure is logged). It sends no `X-Frame-Options`. Middleware sets this per request over
the deny-all policy next.config gives `/embed`; see
`apps/web/SECURITY.md`.

## Freshness

Each instance caches an endpoint's list for 30 seconds, least recently used
first out; unknown endpoints are cached apart, so requests for random slugs
can't push out the ones in use. A save clears the saving instance's CORS
cache; middleware keeps its own copy, and every other cache picks the change
up within 30 seconds, so a removed origin keeps working that long.
