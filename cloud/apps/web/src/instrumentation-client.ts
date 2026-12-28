import { config } from "zod/v4/core";
import posthog from "posthog-js";
// PostHog's optional parts are bundled here instead of fetched from its CDN at
// runtime, so the app never runs third-party script it did not ship
// (`disable_external_dependency_loading` below).
import "posthog-js/dist/dead-clicks-autocapture";
import "posthog-js/dist/web-vitals-with-attribution";
import { ANALYTICS_APP, isAnalyticsLocation, scrubProperties } from "@/lib/analytics/browser";

/**
 * Runs in the browser before hydration, so before any client module builds a
 * schema. Zod otherwise probes `new Function("")` to decide whether to compile
 * object parsers, which the enforced CSP (no `'unsafe-eval'`) blocks
 * and reports as a `script-src` `eval` violation on every page that uses a
 * form. Jitless parsing never evaluates strings.
 */
config({ jitless: true });

/**
 * Starts browser product analytics before the app becomes interactive. Off
 * unless the build has a PostHog token.
 *
 * Captured automatically: pageviews on every route change, page leaves (time
 * on page and scroll depth), clicks and form submits without their text, rage
 * and dead clicks, heatmaps and web vitals. Session recording stays off: the
 * app shows customer data and credentials.
 */
const token = process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN;
const host = process.env.NEXT_PUBLIC_POSTHOG_HOST || "https://us.i.posthog.com";
const environment = process.env.NEXT_PUBLIC_VERCEL_ENV || process.env.NODE_ENV;

if (!token) {
  if (process.env.NODE_ENV === "development") {
    console.warn(
      "NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN variable required by PostHog is missing or un-configured, this causes events to be silently missed. This error stops appearing once NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN is configured",
    );
  }
} else if (isAnalyticsLocation(window.location)) {
  try {
    posthog.init(token, {
      api_host: host,
      // The app for the ingestion host's region: eu.i.posthog.com → eu.posthog.com.
      ui_host: host.replace(".i.posthog.com", ".posthog.com"),
      defaults: "2026-08-30",
      person_profiles: "identified_only",
      disable_external_dependency_loading: true,
      disable_session_recording: true,
      disable_surveys: true,
      capture_dead_clicks: true,
      // Clicked elements can show dataset, table and column names, in their
      // text and in attributes such as aria-label and title.
      mask_all_text: true,
      mask_all_element_attributes: true,
      before_send: (event) => {
        // A client-side navigation can reach the embed after PostHog started.
        if (!event || !isAnalyticsLocation(window.location)) return null;
        event.properties = {
          ...(scrubProperties(event.properties) as typeof event.properties),
          app: ANALYTICS_APP,
          environment,
        };
        if (event.$set) event.$set = scrubProperties(event.$set) as typeof event.$set;
        if (event.$set_once) {
          event.$set_once = scrubProperties(event.$set_once) as typeof event.$set_once;
        }
        return event;
      },
    });
  } catch (error) {
    console.error("PostHog failed to start", error);
  }
}
