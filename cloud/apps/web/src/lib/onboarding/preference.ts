import { z } from "zod";

/**
 * The build path a project chose before decision 0020 removed the question.
 * New projects never set it; it is read only so a project that chose
 * "code, with help building a model" keeps that setup (export at the end)
 * until the app's export to code replaces it. Where a model lives
 * follows its live release, not this.
 */
export const onboardingPreferenceSchema = z.discriminatedUnion("deployment", [
  z.object({ deployment: z.literal("ui"), startingPoint: z.literal("assisted") }).strict(),
  z
    .object({
      deployment: z.literal("code"),
      startingPoint: z.enum(["existing", "assisted"]).nullable(),
    })
    .strict(),
]);

export type OnboardingPreference = z.infer<typeof onboardingPreferenceSchema>;
