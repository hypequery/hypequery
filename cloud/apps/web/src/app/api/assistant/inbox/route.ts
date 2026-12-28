import { z } from "zod";
import { closeInboxItem, countOpenInbox, listInbox } from "@/lib/assistant/inbox";
import { contractLabels } from "@/lib/assistant/inbox-items";
import { readActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import { readJson } from "@/lib/http/bounded-body";
import { authorizeSemanticDraftRequest, json } from "@/lib/semantic-draft/request";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const id = z.string().uuid();
const closeSchema = z.union([
  z.object({ source: z.literal("request"), id, action: z.enum(["drafted", "dismissed"]) }).strict(),
  z
    .object({ source: z.literal("feedback"), id, action: z.enum(["noChange", "dismissed"]) })
    .strict(),
  // "Start a draft": the draft it opened, whose publish releases the item.
  z
    .object({ source: z.literal("feedback"), id, action: z.literal("drafted"), draftId: id })
    .strict(),
]);

/**
 * The Inbox (Developers and Admins, `deployment:publish`): open items, or
 * `?status=closed` for the history; `?count=open` is the link's count.
 */
export async function GET(request: Request) {
  const auth = await authorizeSemanticDraftRequest(request, false, "deployment:publish");
  if (auth.response) return auth.response;
  const params = new URL(request.url).searchParams;
  const projectId = auth.target.project.id;
  try {
    if (params.get("count") === "open") return json({ open: await countOpenInbox(projectId) });
    const state = params.get("status") === "closed" ? "closed" : "open";
    // Steps read as the live model labels them; without a release they're humanized names.
    const live = await readActiveDeploymentContract(auth.target.target).catch(() => undefined);
    return json({ items: await listInbox(projectId, state, contractLabels(live?.deployment)) });
  } catch (error) {
    console.error("Loading the inbox failed.", error);
    return json({ error: "Could not load the inbox." }, 500);
  }
}

/** Closes an item: dismissed, no change needed, or a draft was started from it. */
export async function PATCH(request: Request) {
  const auth = await authorizeSemanticDraftRequest(request, true, "deployment:publish");
  if (auth.response) return auth.response;
  const parsed = closeSchema.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: "Send an item and how it was closed." }, 400);
  try {
    const closed = await closeInboxItem({
      ...parsed.data,
      projectId: auth.target.project.id,
      userId: auth.userId,
    });
    if (!closed) return json({ error: "That item is no longer open." }, 404);
    return json({ closed: true });
  } catch (error) {
    console.error("Closing an inbox item failed.", error);
    return json({ error: "Could not update the item." }, 500);
  }
}
