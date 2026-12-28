/**
 * Where browsers send CSP violation reports (collect, fix, then
 * enforce). Only `report-uri`: every browser supports it, and Chromium
 * ignores it once `report-to` is present, whose delivery we couldn't observe.
 */
export const CSP_REPORT_PATH = "/api/csp-report";

/** Pages meant to be framed (the hosted embed) live under this path on the app host. */
export const EMBED_PATH = "/embed";

/**
 * Our hosted deployment's customer endpoint hosts, which middleware rewrites
 * into the customer gateway. These rules are fixed when the app is built. A
 * self-hosted instance names its customer domain at runtime, so middleware
 * sets the same headers there (`customerHostSecurityHeaders`).
 */
const CUSTOMER_HOST = "(.*\\.)?hypequery\\.app";

/**
 * Every source the app loads from is this origin: fonts are
 * self-hosted by `next/font`, Google sign-in and OAuth consent are full-page
 * redirects, and the browser calls only this origin's API (the gateway, the
 * assistant and the API explorer included). PostHog, Resend and the executor
 * are called server-side. The one exception, in a build with product analytics,
 * is PostHog's ingestion host, named exactly in `connect-src` (`analyticsOrigin`). A new origin has to be added
 * here, deliberately, with a test.
 */
const DEFAULT_ANALYTICS_HOST = "https://us.i.posthog.com";

/**
 * The one third-party origin the browser calls: PostHog's ingestion host
 * (`instrumentation-client.ts`), the same value that file passes to
 * `posthog.init`. Null in a build without a PostHog token, which calls nobody.
 * Reduced to its origin, and `https` only; anything else falls back to the
 * default rather than widening the policy.
 *
 * @param {string | undefined} [value]
 * @param {string | undefined} [token]
 */
export function analyticsOrigin(
  value = process.env.NEXT_PUBLIC_POSTHOG_HOST,
  token = process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN,
) {
  if (!token) return null;
  try {
    const url = new URL(value || DEFAULT_ANALYTICS_HOST);
    if (url.protocol === "https:" && !url.username && !url.password) return url.origin;
  } catch {}
  return DEFAULT_ANALYTICS_HOST;
}

const APP_DIRECTIVES = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "form-action 'self'",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self' data:",
  "frame-src 'self'",
  "worker-src 'self'",
];

/** `'none'`, `'self'`, or an origin (`https://app.acme.com`, `https://*.acme.com:8443`). */
const FRAME_ANCESTOR =
  /^(?:'none'|'self'|https?:\/\/(?:\*\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*(?::\d{1,5})?)$/i;

/**
 * An exact origin a page may also call (`connect-src`): https, or plain http
 * on localhost and its subdomains for local development. No paths, wildcards or schemes alone.
 */
const CONNECT_ORIGIN =
  /^(?:https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+(?::\d{1,5})?|http:\/\/(?:(?:[a-z0-9-]+\.)*localhost|127\.0\.0\.1)(?::\d{1,5})?)$/i;

/** Request header middleware passes the per-request nonce on, for the root layout. */
export const NONCE_HEADER = "x-nonce";

/** A base64 nonce from 16 random bytes, per request. */
export function createNonce() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes));
}

/**
 * `script-src`: with a nonce, only scripts carrying it run, and with
 * `'strict-dynamic'` the chunks they load (`'self'` is the fallback for
 * browsers without CSP3). Next.js stamps the nonce on its own scripts, reading
 * it from the request's CSP header. Without one (customer hosts, which serve
 * only API responses) scripts come from this origin and nothing inline runs.
 * Development adds `'unsafe-eval'` for React's dev tooling and Fast Refresh.
 *
 * @param {string | undefined} nonce
 * @param {boolean} development
 */
function scriptSources(nonce, development) {
  const sources = nonce ? ["'self'", `'nonce-${nonce}'`, "'strict-dynamic'"] : ["'self'"];
  if (development) sources.push("'unsafe-eval'");
  return sources.join(" ");
}

/**
 * The app's Content Security Policy. `frameAncestors` is `'none'` for the
 * app; the hosted embed passes the origins a project allows to frame it.
 * Sources are validated: a customer-configured value can't add directives.
 * Styles keep `'unsafe-inline'` (Radix, Sonner and CodeMirror set inline
 * styles at runtime), so a nonce is never added to `style-src`, where it
 * would make browsers ignore `'unsafe-inline'`.
 *
 * `connectOrigins` adds exact origins to `connect-src`, for the hosted embed
 * only: its SDK calls the project's customer domain.
 *
 * `imageOrigins` adds origins to `img-src`, for the hosted embed only: the
 * host's assistant icon may live on one of the project's allowed origins.
 * Exact origins only, never a scheme or a wildcard, so a markdown image in an
 * answer still can't reach any other host.
 *
 * @param {{ frameAncestors?: string[]; connectOrigins?: string[]; imageOrigins?: string[]; report?: boolean; nonce?: string; development?: boolean }} [options]
 */
export function contentSecurityPolicy({
  frameAncestors = ["'none'"],
  connectOrigins = [],
  imageOrigins = [],
  report = true,
  nonce,
  development = false,
} = {}) {
  if (frameAncestors.length === 0) throw new Error("frameAncestors needs at least one source");
  for (const source of frameAncestors) {
    if (typeof source !== "string" || !FRAME_ANCESTOR.test(source)) {
      throw new Error(`Invalid frame-ancestors source: ${JSON.stringify(source)}`);
    }
  }
  if (frameAncestors.includes("'none'") && frameAncestors.length > 1) {
    throw new Error("'none' can't be combined with other frame-ancestors sources");
  }
  if (nonce !== undefined && !/^[A-Za-z0-9+/]{16,}={0,2}$/.test(nonce)) {
    throw new Error("Invalid nonce");
  }
  for (const origin of connectOrigins) {
    if (typeof origin !== "string" || !CONNECT_ORIGIN.test(origin)) {
      throw new Error(`Invalid connect-src origin: ${JSON.stringify(origin)}`);
    }
  }
  for (const origin of imageOrigins) {
    if (
      typeof origin !== "string" ||
      origin.startsWith("'") ||
      origin.includes("*") ||
      !FRAME_ANCESTOR.test(origin)
    ) {
      throw new Error(`Invalid img-src origin: ${JSON.stringify(origin)}`);
    }
  }
  const analytics = analyticsOrigin();
  return [
    ...APP_DIRECTIVES,
    ["img-src 'self' data: blob:", ...imageOrigins].join(" "),
    ["connect-src 'self'", ...(analytics ? [analytics] : []), ...connectOrigins].join(" "),
    `script-src ${scriptSources(nonce, development)}`,
    `frame-ancestors ${frameAncestors.join(" ")}`,
    ...(report ? [`report-uri ${CSP_REPORT_PATH}`] : []),
  ].join("; ");
}

const FRAMING_INDEPENDENT_HEADERS = [
  {
    key: "Permissions-Policy",
    value: "camera=(), geolocation=(), microphone=(), payment=(), usb=()",
  },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-DNS-Prefetch-Control", value: "off" },
  { key: "X-Permitted-Cross-Domain-Policies", value: "none" },
];

const hsts = (production) =>
  production ? [{ key: "Strict-Transport-Security", value: "max-age=31536000" }] : [];

/**
 * Whether the app-wide CSP is enforced: by default in production
 * builds (`NODE_ENV=production`, so Vercel previews too), report-only in
 * development and tests. `CSP_ENFORCE=false` (or `0`) is the explicit opt-out
 * to report-only, for a review period or an emergency; `true` (or `1`)
 * enforces anywhere. Any other value keeps the default, so a typo can't turn
 * enforcement off. Middleware reads it per request, so a changed value applies
 * once the deployment picks up the new environment.
 *
 * @param {string | undefined} [value]
 * @param {boolean} [production]
 */
export function cspEnforced(
  value = process.env.CSP_ENFORCE,
  production = process.env.NODE_ENV === "production",
) {
  const setting = value?.trim() ?? "";
  if (/^(1|true)$/i.test(setting)) return true;
  if (/^(0|false)$/i.test(setting)) return false;
  return production;
}

/**
 * The CSP header for one app or embed response, set by middleware because it
 * carries that request's nonce. The app policy follows `cspEnforced()`:
 * enforced in production unless `CSP_ENFORCE=false`. The hosted embed
 * is always enforced, framable only by `frameAncestors`.
 *
 * @param {{ nonce: string; frameAncestors?: string[]; connectOrigins?: string[]; imageOrigins?: string[]; enforce?: boolean; development?: boolean }} options
 */
export function contentSecurityPolicyHeader({
  nonce,
  frameAncestors,
  connectOrigins,
  imageOrigins,
  enforce = cspEnforced(),
  development = process.env.NODE_ENV !== "production",
}) {
  return {
    key: enforce ? "Content-Security-Policy" : "Content-Security-Policy-Report-Only",
    value: contentSecurityPolicy({
      nonce,
      frameAncestors,
      connectOrigins,
      imageOrigins,
      development,
    }),
  };
}

/**
 * Static headers for app responses; middleware adds the CSP. Customer hosts,
 * which middleware rewrites without a nonce, get theirs here (`withCsp`).
 */
export function securityHeaders(
  production = process.env.NODE_ENV === "production",
  { withCsp = false, enforce = cspEnforced(), report = true } = {},
) {
  return [
    ...(withCsp
      ? [
          {
            key: enforce ? "Content-Security-Policy" : "Content-Security-Policy-Report-Only",
            value: contentSecurityPolicy({ report }),
          },
        ]
      : []),
    ...FRAMING_INDEPENDENT_HEADERS,
    { key: "X-Frame-Options", value: "DENY" },
    ...hsts(production),
  ];
}

/**
 * Every customer-host path except the sign-in pages (`lib/tenant-mcp/pages.ts`),
 * which send a stricter CSP of their own. Browsers apply every policy a response
 * carries, and this one's `form-action 'self'` would block the consent form's
 * redirect to the customer's identity provider.
 */
const CUSTOMER_CSP_PATHS = "/((?!oauth/(?:authorize|callback)(?:/|$)).*)";
const customerCspPath = new RegExp(`^${CUSTOMER_CSP_PATHS}$`);

/** A CSP without a nonce or a report endpoint: a customer host's paths go to the customer's API. */
const customerHostCsp = () => ({
  key: cspEnforced() ? "Content-Security-Policy" : "Content-Security-Policy-Report-Only",
  value: contentSecurityPolicy({ report: false }),
});

/**
 * Every header a customer endpoint host carries on a path: the app's static
 * headers, and a CSP unless the page there sends its own.
 *
 * @param {string} pathname
 */
export function customerHostSecurityHeaders(
  pathname,
  production = process.env.NODE_ENV === "production",
) {
  return [
    ...(customerCspPath.test(pathname) ? [customerHostCsp()] : []),
    ...securityHeaders(production),
  ];
}

/**
 * Static headers for the hosted embed: no `X-Frame-Options`, which
 * can't name origins and which Next can't remove later. Middleware adds the
 * enforced CSP with the project's allowed origins as `frame-ancestors`.
 */
export function embedSecurityHeaders(production = process.env.NODE_ENV === "production") {
  return [...FRAMING_INDEPENDENT_HEADERS, ...hsts(production)];
}

const customerHost = [{ type: "host", value: CUSTOMER_HOST }];
const notEmbed = `/((?!${EMBED_PATH.slice(1)}(?:/|$)).*)`;

/**
 * next.config `headers()` rules. Next applies every matching rule and a
 * route can't override them, so the embed path is excluded from the app
 * rule rather than overridden. The app and embed CSP come from middleware,
 * one per response. Customer hosts carry no report endpoint (their paths go
 * to the customer's API), so their CSP doesn't report.
 */
export function securityHeaderRules(production = process.env.NODE_ENV === "production") {
  return [
    { source: notEmbed, missing: customerHost, headers: securityHeaders(production) },
    {
      source: "/:path*",
      has: customerHost,
      headers: securityHeaders(production),
    },
    { source: CUSTOMER_CSP_PATHS, has: customerHost, headers: [customerHostCsp()] },
    { source: EMBED_PATH, missing: customerHost, headers: embedSecurityHeaders(production) },
    {
      source: `${EMBED_PATH}/:path*`,
      missing: customerHost,
      headers: embedSecurityHeaders(production),
    },
  ];
}
