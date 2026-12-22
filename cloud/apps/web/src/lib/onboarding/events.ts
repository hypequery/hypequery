import { z } from "zod";
import { onboardingSteps } from "./stage";

export { onboardingSteps } from "./stage";

/**
 * The upload path on the ClickHouse step. Fixed names only: never a
 * filename, table, size or count crosses into telemetry.
 */
export const uploadFunnelEvents = [
  "upload_started",
  "upload_loaded",
  "upload_failed",
  "upload_retried_as_text",
  "upload_deleted",
] as const;
export type UploadFunnelEvent = (typeof uploadFunnelEvents)[number];

export const onboardingEventSchema = z
  .object({
    step: z.enum(onboardingSteps),
    event: z.enum(["entered", "completed", "skipped", ...uploadFunnelEvents]),
  })
  .strict()
  .refine(({ step, event }) => event !== "completed" || (step !== "model" && step !== "cli"))
  // ClickHouse is required, so only the model and CLI steps can be skipped.
  .refine(({ step, event }) => event !== "skipped" || step === "model" || step === "cli")
  // Uploads happen only on the ClickHouse step.
  .refine(
    ({ step, event }) =>
      !(uploadFunnelEvents as readonly string[]).includes(event) || step === "clickhouse",
  );
export type OnboardingEvent = z.infer<typeof onboardingEventSchema>;

export function isUploadFunnelEvent(event: string): event is UploadFunnelEvent {
  return (uploadFunnelEvents as readonly string[]).includes(event);
}
