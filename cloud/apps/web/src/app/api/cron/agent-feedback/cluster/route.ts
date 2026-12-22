import { clusterAgentFeedback } from "@/lib/agent-feedback/jobs";
import { runCronJob } from "@/lib/cron/auth";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * Daily (vercel.json): deletes agent feedback past its 180-day retention and
 * the old clusters it leaves empty, then files new reports into
 * clusters (0019 §9).
 */
export async function GET(request: Request) {
  return runCronJob(request, "agent-feedback.cluster", () => clusterAgentFeedback());
}
