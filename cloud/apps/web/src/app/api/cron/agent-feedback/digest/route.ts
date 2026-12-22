import { clusterAgentFeedback } from "@/lib/agent-feedback/jobs";
import { sendFeedbackDigest } from "@/lib/agent-feedback/digest";
import { runCronJob } from "@/lib/cron/auth";
import { instanceHasEntitlement } from "@/lib/entitlements/instance";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * Weekly (vercel.json): clusters what the daily run hasn't yet, then emails
 * the week's digest to AGENT_FEEDBACK_DIGEST_TO, or skips it when unset
 * (0019 §9). Clustering that fails is logged and the digest still
 * goes out, counting what it left unclustered.
 */
export async function GET(request: Request) {
  // The founders' weekly digest is sent only from our hosted deployment (decision 0034).
  if (!instanceHasEntitlement("cloud-agent-feedback-digest")) {
    return new Response(null, { status: 404 });
  }
  return runCronJob(request, "agent-feedback.digest", async () => {
    const clustered = await clusterAgentFeedback().then(
      (clustering) => clustering.clustered,
      (error: unknown) => {
        console.error("Agent feedback could not be clustered before the digest.", {
          code: "HQ_CLOUD_FEEDBACK_CLUSTER_FAILED",
          ...(error instanceof Error ? { name: error.name, message: error.message } : {}),
        });
        return null;
      },
    );
    const digest = await sendFeedbackDigest();
    return { clustered, digest };
  });
}
