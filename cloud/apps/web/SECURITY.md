# Browser security policy

The app responses enforce content-type sniffing, framing, referrer, browser
capability, and production transport protections. The Content Security Policy
is enforced by default in production builds (the published image included)
and report-only in development and tests.
`CSP_ENFORCE=false` (or `0`) is the explicit opt-out to report-only;
`CSP_ENFORCE=true` (or `1`) enforces anywhere; any other value keeps the
default. Middleware reads `CSP_ENFORCE` per request, so a change applies
when the web service restarts.

Every source is this origin, except PostHog's ingestion host, which the
policy names whether or not the build sends product analytics (an image
does only when built with `NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN`). Fonts are self-hosted by `next/font`; sign-in
providers, their callbacks and MCP/CLI consent are full-page
navigations, which CSP doesn't restrict; the browser calls only this origin's
API (gateway, assistant, API explorer) and sends product analytics to PostHog
(`connect-src` names that one https origin, from `NEXT_PUBLIC_POSTHOG_HOST`,
via `analyticsOrigin`); the mail provider and the executor are called server-side. The
hosted embed page (`/embed/{slug}`) is the one exception: its SDK calls the
project's customer domain, so its CSP alone adds that exact origin
(`embedApiOrigin(slug)`, validated as one https origin) to `connect-src`. So
`frame-src` and `worker-src` are `'self'`, and `img-src` is `'self' data: blob:`, with no scheme sources or
wildcards. A new browser-side origin goes into `security-headers.mjs` deliberately,
with `src/lib/http/csp-policy.test.ts` updated. Production never allows
`'unsafe-eval'`: the browser sets Zod to jitless in `src/instrumentation-client.ts`,
since its `new Function` probe is otherwise reported as an `eval` violation.

Scripts run only with a nonce: middleware makes one per response and
sends `script-src 'self' 'nonce-…' 'strict-dynamic'`, with no `'unsafe-inline'`.
Next.js reads the nonce from the request's CSP header (enforced or
report-only) and stamps it on the scripts it renders; the root layout reads it
from `x-nonce` for the theme bootstrap. Any other inline script, including one
added by new code, needs `nonce` from `headers().get("x-nonce")`. Reading the
header renders every page per request, which a nonce requires. Styles keep
`'unsafe-inline'` (Radix, Sonner and CodeMirror set inline styles) and never
get a nonce, which would make browsers ignore it. Development adds
`'unsafe-eval'` for React's tooling.

Browsers send violations to `POST /api/csp-report` (`report-uri`), which logs
each as a `csp violation` line: directive, blocked origin (or `inline` /
`eval`), document path and source file, never query strings, fragments or
userinfo. It is unauthenticated, as browsers require, stores nothing, reads at
most 32 KB and 10 reports per request, and logs each kind of violation
(directive, blocked, page) at most once a minute per instance with a count of
repeats. Forged reports can't weaken anything, only add noise; if that becomes
a problem, rate-limit the path at your proxy.

The CSP comes from middleware (`contentSecurityPolicyHeader()`), since it
carries the request's nonce; the other headers come from
`securityHeaderRules()` in `security-headers.mjs`, which Next applies to every
matching path and a route can't override or remove. So:

- App pages, auth pages, OAuth consent and API routes get the app policy
  (enforced in production unless `CSP_ENFORCE=false`) and
  `X-Frame-Options: DENY`.
- `/embed` and `/embed/*` on the app host (the hosted embed) get no
  `X-Frame-Options` and an enforced policy, whatever `CSP_ENFORCE` says, whose
  `frame-ancestors` are the project's allowed origins, or `'none'` when it
  lists none or the endpoint is unknown. `contentSecurityPolicy({
  frameAncestors })` validates each origin so a configured value can't add
  directives. The hosted embed is `/embed/{endpointSlug}/…`
  (`docs/embed-origins.md`). Each response carries exactly one CSP.
  `frame-ancestors` has no effect in a report-only policy.
- The hosted embed page talks to the page framing it only over the
  `embed-js` postMessage bridge (`packages/embed/src/bridge`). It refuses to
  run at the top level; accepts messages only from `window.parent` and only
  from an allowed origin; after the handshake posts only to that origin; and
  checks every command's shape. The end user's token comes from the host's
  `getToken` over the bridge, held in memory, never in the URL, a cookie or
  storage. The SDK in the frame calls the customer domain with it, and the
  end-user API's CORS allows the app origin for exactly this page.
- Customer hosts (each project's host under the customer domain), whose
  paths all go to the customer gateway, are rewritten before any nonce is
  made. Middleware sets their policy (`customerHostSecurityHeaders()`):
  `script-src 'self'` and no `report-uri`, since a report would be forwarded
  to the customer's API. The embed is served from the app host.
