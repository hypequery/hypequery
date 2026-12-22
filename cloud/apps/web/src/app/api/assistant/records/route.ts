import { z } from "zod";

import { json } from "@/lib/semantic-draft/request";
import { authorizeRecordRequest, notFound } from "@/lib/chat-record/access";
import { readRecordByRequest } from "@/lib/chat-record/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const requestId = z.string().uuid();

/**
 * The turn record behind a Logs entry (`?requestId=`, the request log's id), so Logs can
 * offer "Open trace" while the record exists. Only for the chat's own member:
 * Logs show every member's turns, traces only your own.
 */
export async function GET(request: Request) {
  const auth = await authorizeRecordRequest(request, false);
  if (auth.response) return auth.response;
  const id = requestId.safeParse(new URL(request.url).searchParams.get("requestId"));
  if (!id.success) return notFound();
  const found = await readRecordByRequest(auth.reader, id.data);
  return found ? json(found) : notFound();
}
