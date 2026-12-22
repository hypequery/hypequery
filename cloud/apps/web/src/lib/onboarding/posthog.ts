import { createHash, randomUUID } from "node:crypto";
import { isUploadFunnelEvent, type OnboardingEvent } from "./events";
import type { OnboardingPreference } from "./preference";

export type PostHogEvent = {
  uuid: string;
  event: string;
  timestamp: string;
  properties: {
    distinct_id: string;
    organization_id: string;
    $process_person_profile: false;
    $geoip_disable: true;
    schema_version: 1;
    step?: string;
    had_published_before_observation?: boolean;
    deployment?: OnboardingPreference["deployment"];
    starting_point?: OnboardingPreference["startingPoint"];
  };
};
export type PublicationObservation = { publishedAt: Date };
export function posthogConfiguration() {
  const token = process.env.POSTHOG_PROJECT_TOKEN?.trim();
  const host = process.env.POSTHOG_HOST?.trim();
  if (!token || !host) return null;
  try {
    const url = new URL(host);
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash)
      return null;
    url.pathname = `${url.pathname.replace(/\/$/, "")}/batch/`;
    return { token, endpoint: url.toString() };
  } catch {
    return null;
  }
}

/** Stable UUIDv5 makes retries/backfills of the same canonical publication idempotent. */
function publicationId(organizationId: string, timestamp: string) {
  const namespace = Buffer.from("6ba7b8109dad11d180b400c04fd430c8", "hex");
  const bytes = createHash("sha1")
    .update(namespace)
    .update(JSON.stringify(["hypequery:onboarding:publication:v1", organizationId, timestamp]))
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function baseProperties(organizationId: string) {
  return {
    distinct_id: `organization:${organizationId}`,
    organization_id: organizationId,
    $process_person_profile: false as const,
    $geoip_disable: true as const,
    schema_version: 1 as const,
  };
}

/** No customer data, user IDs or arbitrary properties may cross this boundary. */
export function onboardingPostHogEvents(
  organizationId: string,
  input: OnboardingEvent | { step: "answer"; event: "completed" } | null,
  publication: PublicationObservation | null,
  now = new Date(),
): PostHogEvent[] {
  const properties = baseProperties(organizationId);
  const events: PostHogEvent[] = input
    ? [
        {
          uuid: randomUUID(),
          event:
            input.step === "answer"
              ? "onboarding_verified_answer"
              : isUploadFunnelEvent(input.event)
                ? `onboarding_${input.event}`
                : `onboarding_step_${input.event}`,
          timestamp: now.toISOString(),
          properties: {
            ...properties,
            step: input.step,
            had_published_before_observation: Boolean(
              publication && publication.publishedAt.getTime() <= now.getTime(),
            ),
          },
        },
      ]
    : [];
  if (publication) {
    const timestamp = publication.publishedAt.toISOString();
    events.push({
      uuid: publicationId(organizationId, timestamp),
      event: "onboarding_published",
      timestamp,
      properties,
    });
  }
  return events;
}

/** One bounded request, one retry using the same UUIDs and timestamps. Never throws. */
export async function capturePostHogEvents(
  configuration: NonNullable<ReturnType<typeof posthogConfiguration>>,
  events: readonly PostHogEvent[],
) {
  if (!events.length) return;
  const body = JSON.stringify({ token: configuration.token, batch: events });
  const signal = AbortSignal.timeout(1500);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetch(configuration.endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
        signal,
        cache: "no-store",
        redirect: "error",
      });
      if (response.ok) return;
      if (response.status !== 429 && response.status < 500) break;
    } catch {
      // Retry only while the original total deadline still permits delivery.
    }
    if (signal.aborted) break;
  }
  console.error("Onboarding event could not be delivered to PostHog.");
}
