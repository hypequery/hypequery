import posthog from "posthog-js";

/**
 * Browser product analytics (PostHog), started from `instrumentation-client.ts`.
 *
 * The marketing site sends to the same PostHog project. Every event carries
 * `app`, which is how the two are told apart.
 *
 * What may leave the browser is deliberately narrow (docs/product-analytics.md):
 * a user ID, an organisation ID and a role, never an email or a name; paths
 * without query strings or fragments; clicked elements without their text.
 */
export const ANALYTICS_APP = "cloud";

type EventProperties = Record<string, string | number | boolean | null | undefined>;

/** The hosted embed and customer gateway hosts belong to customers' end users. */
export function isAnalyticsLocation({
  hostname,
  pathname,
}: {
  hostname: string;
  pathname: string;
}) {
  const host = hostname.toLowerCase();
  if (host === "hypequery.app" || host.endsWith(".hypequery.app")) return false;
  if (pathname === "/embed" || pathname.startsWith("/embed/")) return false;
  return !TOKEN_PATH_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

/**
 * Pages whose path carries a credential: the one-time ClickHouse connection
 * link (where the password is typed) and a beta invite. PostHog stays off them,
 * and `redactPathSecrets` covers any later event that still names them.
 */
const TOKEN_PATH_PREFIXES = ["/connect/"];
const TOKEN_PATH = /(\/(?:connect|beta\/join)\/)[^/?#"\s]+/g;

/** Replaces the token segment of `/connect/<token>`. */
export function redactPathSecrets(value: string) {
  return value.replace(TOKEN_PATH, "$1:token");
}

/**
 * Query strings and fragments can carry magic-link tokens, OAuth codes,
 * invitation IDs and CLI device codes. Keep only origin and path.
 */
export function stripUrlSecrets(value: string) {
  const end = value.search(/[?#]/);
  return redactPathSecrets(end === -1 ? value : value.slice(0, end));
}

const URL_PROPERTY = /(^|[_$])(url|referrer|href|pathname)$/i;
/** A property name that is itself a page URL, such as the keys of `$heatmap_data`. */
const URL_KEY = /^(https?:\/\/|\/)/i;
/** Autocapture's flattened element list: `a.link:attr__href="/keys?tab=1"nth-child="2"`. */
const ELEMENTS_CHAIN_HREF = /(attr__href="[^"?#]*)[?#][^"]*"/g;

/** Applies `stripUrlSecrets` to every URL-valued property, nested ones included. */
export function scrubProperties(value: unknown, key = "", depth = 0): unknown {
  if (typeof value === "string") {
    if (key === "$elements_chain") {
      return redactPathSecrets(value.replace(ELEMENTS_CHAIN_HREF, '$1"'));
    }
    return URL_PROPERTY.test(key) ? stripUrlSecrets(value) : value;
  }
  if (depth > 4 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((item) => scrubProperties(item, key, depth + 1));
  const scrubbed: Record<string, unknown> = {};
  for (const [name, item] of Object.entries(value)) {
    const next = scrubProperties(item, name, depth + 1);
    // Heatmaps key their data by page URL; two URLs can collapse to one path.
    const scrubbedName = URL_KEY.test(name) ? stripUrlSecrets(name) : name;
    const existing = scrubbed[scrubbedName];
    scrubbed[scrubbedName] =
      Array.isArray(existing) && Array.isArray(next) ? [...existing, ...next] : next;
  }
  return scrubbed;
}

/** A custom event. A no-op until PostHog has started, so callers never check. */
export function captureEvent(event: string, properties?: EventProperties) {
  if (typeof window === "undefined" || !posthog.__loaded) return;
  posthog.capture(event, properties);
}

/**
 * Ties this browser's events to the signed-in user and their organisation.
 * IDs only: the profile gets no email, name or other personal detail.
 */
export function identifyUser({
  userId,
  organizationId,
  role,
}: {
  userId: string;
  organizationId?: string;
  role?: string;
}) {
  if (typeof window === "undefined" || !posthog.__loaded) return;
  if (posthog.get_distinct_id() !== userId) posthog.identify(userId);
  if (organizationId) {
    posthog.group("organization", organizationId);
    posthog.register({ organization_id: organizationId, organization_role: role });
  } else {
    posthog.resetGroups();
    posthog.unregister("organization_id");
    posthog.unregister("organization_role");
  }
}

/** On sign-out, so the next person on this browser starts as someone new. */
export function resetAnalytics() {
  if (typeof window === "undefined" || !posthog.__loaded) return;
  posthog.reset();
}
