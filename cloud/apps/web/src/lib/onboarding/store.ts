import { after } from "next/server";
import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { deploymentVersions, projects } from "@/db/schema";
import type { OnboardingEvent } from "./events";
import {
  capturePostHogEvents,
  onboardingPostHogEvents,
  posthogConfiguration,
  type PostHogEvent,
  type PublicationObservation,
} from "./posthog";

/** Read existing publication history; onboarding creates no local tracking table. */
async function firstPublication(organizationId: string) {
  const [publication] = await db
    .select({ publishedAt: deploymentVersions.publishedAt })
    .from(deploymentVersions)
    .innerJoin(projects, eq(projects.id, deploymentVersions.projectId))
    .where(eq(projects.organizationId, organizationId))
    .orderBy(asc(deploymentVersions.publishedAt))
    .limit(1);
  return publication ?? null;
}

async function record(
  organizationId: string,
  build: (publication: PublicationObservation | null, observedAt: Date) => PostHogEvent[],
) {
  const configuration = posthogConfiguration();
  if (!configuration) return;
  // Capture observation time before deferring, rather than counting delivery latency.
  const observedAt = new Date();
  const work = async () => {
    try {
      // Backfill the immutable first publication so returning customers cannot
      // appear as new onboarding conversions after telemetry is enabled.
      const publication = await firstPublication(organizationId);
      await capturePostHogEvents(configuration, build(publication, observedAt));
    } catch {
      console.error("Onboarding event could not be recorded in PostHog.");
    }
  };
  try {
    after(work);
  } catch {
    // Also usable outside a Next request (for example a registry invoked by a job).
    await work();
  }
}

export async function recordOnboardingEvent(
  organizationId: string,
  input: OnboardingEvent | { step: "answer"; event: "completed" },
) {
  await record(organizationId, (publication, observedAt) =>
    onboardingPostHogEvents(organizationId, input, publication, observedAt),
  );
}

/** Called only after the publication transaction commits, for both the app and the CLI. */
export async function recordOnboardingPublication(organizationId: string) {
  await record(organizationId, (publication, observedAt) =>
    onboardingPostHogEvents(organizationId, null, publication, observedAt),
  );
}
