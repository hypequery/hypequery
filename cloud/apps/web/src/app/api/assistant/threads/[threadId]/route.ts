import { z } from "zod";
import {
  deleteThread,
  linkHandoffDraft,
  pinThread,
  readThread,
  renameThread,
} from "@/lib/assistant/threads";
import { threadView } from "@/lib/assistant/mode";
import { LimitedHistoryError } from "@/lib/dataset-access/history-error";
import { readJson } from "@/lib/http/bounded-body";
import { authorizeSemanticDraftRequest, json } from "@/lib/semantic-draft/request";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Params = { params: Promise<{ threadId: string }> };
const threadId = z.string().uuid();
const patchSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    handoffDraftId: z.string().uuid().optional(),
    /** Pin the chat to the top of the member's list, or unpin it. */
    pinned: z.boolean().optional(),
  })
  .strict()
  .refine(
    (body) =>
      body.title !== undefined || body.handoffDraftId !== undefined || body.pinned !== undefined,
  );

async function authorize(request: Request, params: Params["params"], mutation: boolean) {
  const auth = await authorizeSemanticDraftRequest(request, mutation, "chat:ask");
  if (auth.response) return { response: auth.response } as const;
  const id = threadId.safeParse((await params).threadId);
  if (!id.success) return { response: json({ error: "Chat not found." }, 404) } as const;
  return {
    id: id.data,
    owner: { projectId: auth.target.project.id, userId: auth.userId },
  } as const;
}

const NOT_FOUND = "Chat not found. It may have been deleted, or expired after 90 days unused.";

/** The chat as its member sees it, or why not. */
async function opened(...read: Parameters<typeof readThread>) {
  try {
    const thread = await readThread(...read);
    return thread ? json({ thread: threadView(thread) }) : json({ error: NOT_FOUND }, 404);
  } catch (error) {
    if (error instanceof LimitedHistoryError) return json({ error: error.message }, 403);
    throw error;
  }
}

/** Opens a chat, which also keeps it from expiring. */
export async function GET(request: Request, { params }: Params) {
  const auth = await authorize(request, params, false);
  if (auth.response) return auth.response;
  return opened(auth.owner, auth.id);
}

/** Renames a Published chat, pins or unpins it, or tags it with the draft it handed a change to. */
export async function PATCH(request: Request, { params }: Params) {
  const auth = await authorize(request, params, true);
  if (auth.response) return auth.response;
  const body = patchSchema.safeParse(await readJson(request));
  if (!body.success) return json({ error: "Send a title, a pin or a draft." }, 400);
  if (body.data.pinned !== undefined && !(await pinThread(auth.owner, auth.id, body.data.pinned)))
    return json({ error: NOT_FOUND }, 404);
  if (body.data.title !== undefined && !(await renameThread(auth.owner, auth.id, body.data.title)))
    return json({ error: NOT_FOUND }, 404);
  if (
    body.data.handoffDraftId !== undefined &&
    !(await linkHandoffDraft(auth.owner, auth.id, body.data.handoffDraftId))
  )
    return json({ error: NOT_FOUND }, 404);
  return opened(auth.owner, auth.id, new Date(), false);
}

export async function DELETE(request: Request, { params }: Params) {
  const auth = await authorize(request, params, true);
  if (auth.response) return auth.response;
  return (await deleteThread(auth.owner, auth.id))
    ? json({ deleted: true })
    : json({ error: NOT_FOUND }, 404);
}
