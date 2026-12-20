/**
 * First-party paths for the cookieless analytics tools.
 *
 * Umami and PostHog are served from hypequery.com rather than their own
 * domains, because ad-block lists (uBlock Origin, EasyPrivacy) block
 * cloud.umami.is, gateway.umami.is and *.i.posthog.com. A developer audience
 * runs those lists heavily, so third-party loading drops a large share of
 * visits. next.config.ts rewrites these paths to the vendors.
 *
 * The prefix avoids words filter lists match on (analytics, stats, umami,
 * posthog, ingest). App Router treats `_` folders as private, so no page can
 * ever claim these paths.
 */
export const ANALYTICS_RELAY_PREFIX = '/_hq';

export const UMAMI_RELAY_PATH = `${ANALYTICS_RELAY_PREFIX}/u`;
export const POSTHOG_RELAY_PATH = `${ANALYTICS_RELAY_PREFIX}/p`;

export const UMAMI_SCRIPT_URL = `${UMAMI_RELAY_PATH}/script.js`;

/** Next.js rewrites from the relay paths to each vendor's real origin. */
export function analyticsRelayRewrites() {
  return [
    // The Umami script posts to `${data-host-url}/api/send`.
    { source: `${UMAMI_RELAY_PATH}/script.js`, destination: 'https://cloud.umami.is/script.js' },
    { source: `${UMAMI_RELAY_PATH}/api/send`, destination: 'https://gateway.umami.is/api/send' },
    // PostHog's documented reverse-proxy layout (US region): assets and the
    // remote-config `array` bundle come from the assets host, events from the API host.
    { source: `${POSTHOG_RELAY_PATH}/static/:path*`, destination: 'https://us-assets.i.posthog.com/static/:path*' },
    { source: `${POSTHOG_RELAY_PATH}/array/:path*`, destination: 'https://us-assets.i.posthog.com/array/:path*' },
    { source: `${POSTHOG_RELAY_PATH}/:path*`, destination: 'https://us.i.posthog.com/:path*' },
  ];
}

