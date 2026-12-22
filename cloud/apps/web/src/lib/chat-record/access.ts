import { z } from "zod";

import { authorizeSemanticDraftRequest, json } from "@/lib/semantic-draft/request";
import { can } from "@/lib/organizations/capabilities";
import { getDeploymentTargetByProjectId } from "@/lib/projects/provisioning";
import { locateRecord, type RecordLocation, type RecordReader } from "./store";

/** `run_query`'s tool_use ids, and the record's uuid. */
export const answerIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
export const recordIdSchema = z.string().uuid();

type Missing = Extract<RecordLocation, { found: false }>["reason"];

/**
 * Why a trace can't be shown, by code: the panel shows the message, and the
 * code is what a log or a test can tell apart.
 */
export const RECORD_NOT_FOUND = {
  "trace-other-member":
    "This trace is from another member's chat. Traces are private to the member who asked.",
  "trace-not-saved":
    "No trace was saved for this answer. Answers from before traces were added have none; if this answer is still being written, try again when it finishes.",
  "trace-missing": "Trace not found. The chat may have been deleted, or the link is wrong.",
} as const;

export type RecordNotFoundCode = keyof typeof RECORD_NOT_FOUND;

const codeOf: Record<Missing, RecordNotFoundCode> = {
  "other-member": "trace-other-member",
  "not-saved": "trace-not-saved",
  missing: "trace-missing",
};

/**
 * Who may read a record: a member who can chat (`chat:ask`), and then only
 * their own threads' records (the store's `readableBy`). Editors
 * (`deployment:publish`) also see match scores.
 */
export async function authorizeRecordRequest(request: Request, mutation: boolean) {
  const auth = await authorizeSemanticDraftRequest(request, mutation, "chat:ask");
  if (auth.response) return { response: auth.response } as const;
  const reader: RecordReader = { projectId: auth.target.project.id, userId: auth.userId };
  return {
    reader,
    editor: can(auth.context.membership.role, "deployment:publish"),
    auth,
  } as const;
}

type RecordAuth = Exclude<
  Awaited<ReturnType<typeof authorizeRecordRequest>>,
  { response: unknown }
>;

/**
 * The request, moved to the project its record is in. The project comes from
 * the browser's project cookie, which another tab may have changed since this
 * chat was opened; a member's own record in another project of their
 * organization is still theirs, so its routes read and write it there. Any
 * other outcome is a 404 that says why.
 */
export async function scopeToRecord(
  auth: RecordAuth,
  where: { readonly answerId: string } | { readonly recordId: string },
): Promise<RecordAuth | { readonly response: Response }> {
  const organizationId = auth.auth.context.organization.id;
  const location = await locateRecord({ organizationId, userId: auth.reader.userId }, where);
  if (!location.found) {
    const code = codeOf[location.reason];
    // Counted without the ids, which say nothing an operator needs.
    console.warn("Chat turn record not found.", {
      event: "chat_turn_record_not_found",
      code,
      ...("answerId" in where ? { by: "answer" } : { by: "record" }),
    });
    return { response: notFound(code) };
  }
  if (location.projectId === auth.reader.projectId) return auth;
  const target = await getDeploymentTargetByProjectId(organizationId, location.projectId);
  if (!target) return { response: notFound("trace-missing") };
  return {
    ...auth,
    reader: { ...auth.reader, projectId: target.project.id },
    auth: { ...auth.auth, target },
  };
}

export const notFound = (code: RecordNotFoundCode = "trace-missing") =>
  json({ error: RECORD_NOT_FOUND[code], code }, 404);
