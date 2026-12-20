/**
 * First-party paths for the cookieless analytics tools.
 *
 * Umami and PostHog are served from hypequery.com rather than their own
 * domains, because ad-block lists (uBlock Origin, EasyPrivacy) block
 * cloud.umami.is, gateway.umami.is and *.i.posthog.com. A developer audience
 * runs those lists heavily, so third-party loading drops a large share of
 * visits. src/proxy.ts rewrites these paths to the vendors.
 *
 * The prefix avoids words filter lists match on (analytics, stats, umami,
 * posthog, ingest). App Router treats `_` folders as private, so no page can
 * ever claim these paths.
 */
export const ANALYTICS_RELAY_PREFIX = '/_hq';

export const UMAMI_RELAY_PATH = `${ANALYTICS_RELAY_PREFIX}/u`;
export const POSTHOG_RELAY_PATH = `${ANALYTICS_RELAY_PREFIX}/p`;

export const UMAMI_SCRIPT_URL = `${UMAMI_RELAY_PATH}/script.js`;

/**
 * Relay prefixes and the vendor origin each forwards to, most specific first.
 * The Umami script posts to `${data-host-url}/api/send`. PostHog follows its
 * documented reverse-proxy layout (US region): `static/` and the remote-config
 * `array/` bundle come from the assets host, everything else from the API host.
 */
const RELAY_ROUTES: readonly { prefix: string; origin: string; exact?: boolean }[] = [
  { prefix: UMAMI_SCRIPT_URL, origin: 'https://cloud.umami.is/script.js', exact: true },
  { prefix: `${UMAMI_RELAY_PATH}/api/send`, origin: 'https://gateway.umami.is/api/send', exact: true },
  { prefix: `${POSTHOG_RELAY_PATH}/static/`, origin: 'https://us-assets.i.posthog.com/static/' },
  { prefix: `${POSTHOG_RELAY_PATH}/array/`, origin: 'https://us-assets.i.posthog.com/array/' },
  { prefix: `${POSTHOG_RELAY_PATH}/`, origin: 'https://us.i.posthog.com/' },
];

/** True for requests under the relay prefix. */
export function isAnalyticsRelayPath(pathname: string): boolean {
  return pathname === ANALYTICS_RELAY_PREFIX || pathname.startsWith(`${ANALYTICS_RELAY_PREFIX}/`);
}

/**
 * The vendor URL a relay request forwards to, query string kept, or null when
 * the path is not one the relay serves (it then 404s rather than proxying
 * arbitrary paths to a vendor).
 */
export function analyticsRelayDestination(pathname: string, search = ''): URL | null {
  for (const { prefix, origin, exact } of RELAY_ROUTES) {
    if (exact ? pathname === prefix : pathname.startsWith(prefix)) {
      return new URL(`${origin}${exact ? '' : pathname.slice(prefix.length)}${search}`);
    }
  }
  return null;
}

/**
 * Request headers that must never leave our domain. The browser sends every
 * root-scoped cookie with a same-origin request, including the CMS session
 * (`hq-cms-session`, path `/`), so forwarding them would hand a login
 * credential to an analytics vendor.
 */
const PRIVATE_REQUEST_HEADERS = ['cookie', 'authorization', 'proxy-authorization'] as const;

/** A copy of the request headers that is safe to forward to a vendor. */
export function analyticsRelayRequestHeaders(headers: Headers): Headers {
  const forwarded = new Headers(headers);
  for (const name of PRIVATE_REQUEST_HEADERS) forwarded.delete(name);
  return forwarded;
}
