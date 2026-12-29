import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { assistantNotConfiguredMessage } from "@/lib/entitlements/assistant-key";
import { serverEnvironment } from "@/lib/config/server-environment";
import { readMemberContract } from "@/lib/control-plane/member-contract";
import { publishedMode, threadView } from "@/lib/assistant/mode";
import { claimTurn, readThread, releaseTurn, saveCompaction } from "@/lib/assistant/threads";
import { CompactionError, compactTranscript, type ChatMode } from "@/lib/assistant/chat";
import {
  authorizeSemanticDraftRequest,
  draftErrorResponse,
  json,
} from "@/lib/semantic-draft/request";
import { loadOrCreateDraft } from "@/lib/semantic-draft/draft/store";
import { checkAiCredit } from "@/lib/billing/plan-enforcement";
import { PLAN_LIMIT_STATUS, planLimitBody } from "@/lib/billing/plan-limits";
import { PUBLISHED_ASSISTANT_MODEL } from "@/lib/assistant/limits";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
// CHAT_ROUTE_MAX_SECONDS, as the literal Next needs (turn-limits.test.ts checks they match).
export const maxDuration = 300;

type Params = { params: Promise<{ threadId: string }> };

/**
 * Compact now: the assistant summarizes the conversation so far, which then
 * takes its place for the model. The member keeps seeing every message.
 */
export async function POST(request: Request, { params }: Params) {
  const auth = await authorizeSemanticDraftRequest(request, true, "chat:ask");
  if (auth.response) return auth.response;
  const id = z
    .string()
    .uuid()
    .safeParse((await params).threadId);
  if (!id.success) return json({ error: "Chat not found." }, 404);
  const { anthropicApiKey: apiKey, assistantModel } = serverEnvironment();
  if (!apiKey) return json({ error: assistantNotConfiguredMessage() }, 503);
  const owner = { projectId: auth.target.project.id, userId: auth.userId };

  let mode: ChatMode;
  let thread: Awaited<ReturnType<typeof readThread>>;
  try {
    thread = await readThread(owner, id.data);
  } catch (error) {
    return draftErrorResponse(error, "compact the chat");
  }
  if (!thread) return json({ error: "Chat not found." }, 404);
  if (thread.messages.length < 2) return json({ error: "There is nothing to compact yet." }, 400);
  const organizationId = auth.context.organization.id;
  try {
    // A summary spends AI credit like a turn, so the plan admits it the same way.
    const refusal = await checkAiCredit(organizationId);
    if (refusal) return json(planLimitBody(refusal), PLAN_LIMIT_STATUS);
    if (thread.kind === "draft") {
      const draft = await loadOrCreateDraft(auth.target, auth.userId, thread.draftId!);
      // The prompt and tools don't depend on approval, so the summary fits either mode.
      mode = {
        kind: "draft",
        draftId: thread.draftId!,
        schema: draft.schema,
        approval: "auto",
        base: draft.contract,
      };
    } else {
      mode = await publishedMode(auth.target, readMemberContract(owner, auth.target.target));
    }
  } catch (error) {
    return draftErrorResponse(error, "compact the chat");
  }
  // Summarize the transcript the claim holds: a turn may have finished since the read.
  const claimed = await claimTurn(owner, thread.id);
  if (!claimed) return json({ error: "Wait for the assistant to finish replying." }, 409);
  try {
    const compacted = await compactTranscript({
      client: new Anthropic({ apiKey }),
      mode,
      messages: claimed.messages,
      organizationId: auth.context.organization.id,
      projectId: owner.projectId,
      model: mode.kind === "published" ? PUBLISHED_ASSISTANT_MODEL : assistantModel,
      signal: request.signal,
    });
    await saveCompaction(
      owner,
      thread.id,
      {
        ...compacted,
        entry: { kind: "compaction", auto: false, at: new Date().toISOString() },
      },
      claimed.claim,
    );
  } catch (error) {
    // The credit a failed summary spent is still recorded.
    if (error instanceof CompactionError) return json({ error: error.message }, 502);
    console.error("Chat compaction failed.", error);
    return json({ error: "The conversation could not be summarized. Try again." }, 502);
  } finally {
    await releaseTurn(owner, thread.id, claimed.claim);
  }
  const updated = await readThread(owner, thread.id, new Date(), false);
  return updated ? json({ thread: threadView(updated) }) : json({ error: "Chat not found." }, 404);
}
