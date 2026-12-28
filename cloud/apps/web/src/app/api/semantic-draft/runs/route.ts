import { z } from "zod";
import { readJson } from "@/lib/http/bounded-body";
import { authorizeSemanticDraftRequest, json } from "@/lib/semantic-draft/request";
import {
  loadOrCreateDraft,
  SemanticDraftConflictError,
  SemanticDraftReadOnlyError,
} from "@/lib/semantic-draft/draft/store";
import { readRun, RunConflictError } from "@/lib/semantic-draft/runs/store";
import { runProgress } from "@/lib/semantic-draft/runs/state";
import {
  actOnRun,
  RunConnectionMissingError,
  RunNotCurrentError,
} from "@/lib/semantic-draft/runs/actions";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;
const input = z
  .object({
    action: z.enum(["start", "resume", "cancel"]),
    revision: z.number().int().positive(),
    runId: z.string().uuid().optional(),
  })
  .strict();
export async function GET(request: Request) {
  const auth = await authorizeSemanticDraftRequest(request, false);
  if (auth.response) return auth.response;
  if (!auth.draftId) return json({ error: "Select a draft." }, 400);
  try {
    const draft = await loadOrCreateDraft(auth.target, auth.userId, auth.draftId, {
      claim: false,
    });
    const run = await readRun(draft.projectId, draft.deploymentDraftId);
    return json({
      run: run ? runProgress(run, draft.schema) : null,
      revision: draft.revision,
      canManage: !draft.archived,
    });
  } catch {
    return json({ error: "Could not load onboarding progress." }, 500);
  }
}
export async function POST(request: Request) {
  const auth = await authorizeSemanticDraftRequest(request, true);
  if (auth.response) return auth.response;
  if (!auth.draftId) return json({ error: "Select a draft." }, 400);
  const parsed = input.safeParse(await readJson(request));
  if (!parsed.success)
    return json({ error: "Choose an action and the current draft revision." }, 400);
  try {
    const draft = await loadOrCreateDraft(auth.target, auth.userId, auth.draftId);
    if (
      draft.archived ||
      (parsed.data.action !== "cancel" && parsed.data.revision !== draft.revision)
    )
      throw new SemanticDraftConflictError();
    if (parsed.data.action === "cancel" && !parsed.data.runId)
      return json({ error: "Choose the current run." }, 400);
    const run = await actOnRun(
      draft,
      { userId: auth.userId, organizationId: auth.context.organization.id },
      parsed.data.action,
      parsed.data.runId,
    );
    return json(
      { run: runProgress(run, draft.schema), revision: draft.revision },
      parsed.data.action === "cancel" ? 200 : 202,
    );
  } catch (error) {
    if (error instanceof RunConnectionMissingError)
      return json({ error: "Connect ClickHouse before starting checks." }, 409);
    // Never expose database/ClickHouse errors, which may contain customer data.
    const conflict =
      error instanceof SemanticDraftConflictError ||
      error instanceof RunNotCurrentError ||
      error instanceof SemanticDraftReadOnlyError ||
      error instanceof RunConflictError;
    return json(
      {
        error:
          error instanceof RunConflictError
            ? error.message
            : conflict
              ? "The draft, run or connection changed. Reload and try again."
              : "Could not update onboarding checks.",
      },
      conflict ? 409 : 500,
    );
  }
}
