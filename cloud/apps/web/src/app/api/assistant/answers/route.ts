import { z } from "zod";
import { tileQuerySchema } from "@/lib/analyses/document";
import { memberRunQuery } from "@/lib/analyses/member-query";
import { readDraftDeploymentContract } from "@/lib/control-plane/drafts";
import { readJson } from "@/lib/http/bounded-body";
import { authorizeSemanticDraftRequest, json } from "@/lib/semantic-draft/request";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const bodySchema = z
  .object({ dataset: z.string().min(1).max(128), query: tileQuerySchema })
  .strict();

/**
 * Runs an answer card's query on Production as the member, or on a
 * draft's saved staging release when a draft is selected, so its
 * numbers always come from the data, never from the assistant's reply. The
 * gateway's member path applies the member's role, limits and request logs
 * (the member this route authenticated, not a forwarded cookie).
 */
export async function POST(request: Request) {
  const auth = await authorizeSemanticDraftRequest(request, true, "chat:ask");
  if (auth.response) return auth.response;
  const parsed = bodySchema.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: "Send a valid query." }, 400);
  try {
    // A draft's card runs on that draft's saved staging release, as the member.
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
    })(parsed.data.dataset, parsed.data.query);
    const response = outcome.ok
      ? json({ rows: outcome.rows, ...(outcome.page ? { page: outcome.page } : {}) })
      : json(
          {
            error: outcome.message,
            // Which limit or refusal, so the card can say it in its title and retry a load-dependent one.
            ...(outcome.code ? { code: outcome.code } : {}),
            ...(outcome.retryable === undefined ? {} : { retryable: outcome.retryable }),
          },
          outcome.status >= 400 ? outcome.status : 502,
        );
    // The gateway request behind the card's rows, for support to find.
    if (outcome.requestId) response.headers.set("X-Hypequery-Request-Id", outcome.requestId);
    return response;
  } catch (error) {
    console.error("Answer query failed.", error);
    return json({ error: "The query could not run." }, 500);
  }
}
