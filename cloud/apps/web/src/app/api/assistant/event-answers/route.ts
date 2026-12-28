import { z } from "zod";
import { eventOperationSchema } from "@hypequery/embed/internal/dashboard-lib/event-tile";
import { memberRunQuery } from "@/lib/analyses/member-query";
import { readDraftDeploymentContract } from "@/lib/control-plane/drafts";
import { readJson } from "@/lib/http/bounded-body";
import { authorizeSemanticDraftRequest, json } from "@/lib/semantic-draft/request";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const bodySchema = z
  .object({ dataset: z.string().min(1).max(128), operation: eventOperationSchema })
  .strict();

/**
 * Runs a funnel or retention answer card's operation (AN-V3) as the member,
 * exactly as `/api/assistant/answers` runs a query card's: on Production, or
 * on a draft's saved staging release, through the gateway's member path to
 * the dataset's events route, which checks it against the contract.
 */
export async function POST(request: Request) {
  const auth = await authorizeSemanticDraftRequest(request, true, "chat:ask");
  if (auth.response) return auth.response;
  const parsed = bodySchema.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: "Send a valid funnel or retention operation." }, 400);
  try {
    const staging = auth.draftId
      ? await readDraftDeploymentContract(auth.target.target.project, auth.draftId)
      : undefined;
    if (auth.draftId && staging?.projectId !== auth.target.project.id)
      return json({ error: "This draft has no staging release to query yet." }, 409);
    const outcome = await memberRunQuery({
      request,
      member: { userId: auth.userId },
      target: auth.target.target,
      ...(auth.draftId && staging
        ? { draftId: auth.draftId, readActive: async () => staging }
        : {}),
    })(parsed.data.dataset, parsed.data.operation);
    const response = outcome.ok
      ? json({ rows: outcome.rows })
      : json({ error: outcome.message }, outcome.status >= 400 ? outcome.status : 502);
    if (outcome.requestId) response.headers.set("X-Hypequery-Request-Id", outcome.requestId);
    return response;
  } catch (error) {
    console.error("Event answer failed.", error);
    return json({ error: "The analysis could not run." }, 500);
  }
}
