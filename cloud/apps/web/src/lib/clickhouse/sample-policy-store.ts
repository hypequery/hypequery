import { eq } from "drizzle-orm";
import { db } from "@/db";
import { assistantSamplePolicies } from "@/db/schema";
import {
  DEFAULT_SAMPLE_POLICY,
  samplePolicySchema,
  type SamplePolicy,
} from "@hypequery/onboard-engine/sample-policy";

export async function readSamplePolicy(projectId: string): Promise<SamplePolicy> {
  const rows = await db
    .select({ policy: assistantSamplePolicies.policy })
    .from(assistantSamplePolicies)
    .where(eq(assistantSamplePolicies.projectId, projectId))
    .limit(1);
  return rows[0] ? samplePolicySchema.parse(rows[0].policy) : DEFAULT_SAMPLE_POLICY;
}
export async function saveSamplePolicy(projectId: string, policy: SamplePolicy) {
  const validated = samplePolicySchema.parse(policy);
  await db
    .insert(assistantSamplePolicies)
    .values({ projectId, policy: validated })
    .onConflictDoUpdate({
      target: assistantSamplePolicies.projectId,
      set: { policy: validated },
    });
}
