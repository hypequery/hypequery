import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { projects } from "@/db/schema";
import type { OnboardingPreference } from "./preference";

export async function readOnboardingPreference(projectId: string) {
  const [project] = await db
    .select({ preference: projects.onboardingPreference })
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);
  return project?.preference ?? null;
}

/** A concurrent choice or permanent ownership change requires an explicit reload. */
export async function saveOnboardingPreference(input: {
  projectId: string;
  organizationId: string;
  preference: OnboardingPreference;
  expectedPreference: OnboardingPreference | null;
}) {
  const rows = await db
    .update(projects)
    .set({ onboardingPreference: input.preference })
    .where(
      and(
        eq(projects.id, input.projectId),
        eq(projects.organizationId, input.organizationId),
        sql`${projects.onboardingPreference} IS NOT DISTINCT FROM ${input.expectedPreference === null ? null : JSON.stringify(input.expectedPreference)}::jsonb`,
        sql`(${projects.managedBy} IS NULL OR ${projects.managedBy} = ${input.preference.deployment === "ui" ? "chat" : "code"})`,
      ),
    )
    .returning({ id: projects.id });
  return rows.length > 0;
}
