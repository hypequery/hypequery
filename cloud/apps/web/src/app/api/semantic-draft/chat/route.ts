import { can } from "@/lib/organizations/capabilities";
import { recordOnboardingEvent } from "@/lib/onboarding/store";
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";

import { assistantNotConfiguredMessage } from "@/lib/entitlements/assistant-key";
import { serverEnvironment } from "@/lib/config/server-environment";
import { redactedText } from "@/lib/privacy/redact-secrets";
import {
  createPublishedThread,
  claimTurn,
  ensureDraftThread,
  readDraftThread,
  readThread,
  releaseTurn,
  stopTurn,
  type AssistantThread,
} from "@/lib/assistant/threads";
import { publishedMode } from "@/lib/assistant/mode";
import { runThreadTurn } from "@/lib/assistant/turn";
import { turnStreamId } from "@/lib/chat/turn-stream";
import { detachedTurnResponse, resumeTurnResponse } from "@/lib/chat/turn-run";
import { readBoundedBody, RequestBodyTooLargeError } from "@/lib/http/bounded-body";
import { TURN_DEADLINE_MS } from "@/lib/chat/turn-limits";
import { memberRunQuery } from "@/lib/analyses/member-query";
import { dashboardToolCallbacks } from "@/lib/dashboards/assistant";
import {
  readActiveDeploymentContract,
  type ActiveDeploymentContract,
} from "@/lib/control-plane/active-contract";
import { readMemberContract, type MemberContract } from "@/lib/control-plane/member-contract";
import { memberContract } from "@/lib/dataset-access/member";
import { stagedContract } from "@/lib/assistant/changes";
import type { DraftDeploymentContract } from "@/lib/control-plane/drafts";
import { openDraftSession, type DraftSession } from "@/lib/assistant/draft-session";
import { checkAiCredit } from "@/lib/billing/plan-enforcement";
import { PLAN_LIMIT_STATUS, planLimitBody } from "@/lib/billing/plan-limits";
import type { ChatMode } from "@/lib/assistant/chat";
import {
  authorizeSemanticDraftRequest,
  draftErrorResponse,
  json,
} from "@/lib/semantic-draft/request";
import { readManagedBy, type SemanticDraft } from "@/lib/semantic-draft/draft/store";
import { loggedTurn, startAssistantRequestLog } from "@/lib/request-logs/assistant-recorder";
import { createTurnRecorder } from "@/lib/chat-record/recorder";
import { readRecordByAnswer } from "@/lib/chat-record/store";
import { projectRecord } from "@/lib/chat-record/projection";
import { PUBLISHED_ASSISTANT_MODEL } from "@/lib/assistant/limits";
import { recordProjectActivationEvent } from "@/lib/activation/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
// CHAT_ROUTE_MAX_SECONDS, as the literal Next needs (turn-limits.test.ts checks they match).
export const maxDuration = 300;

const MAX_BODY_BYTES = 256 * 1024;
const uuid = z.string().uuid();

// The transcript is held server-side, so the browser sends only its message.
// Pasted credentials are redacted before the thread or the model sees them.
const chatSchema = z
  .object({
    message: z.string().trim().min(1).max(20_000).transform(redactedText),
    /** What the member sees in place of a generated request, e.g. Fix with AI. */
    displayText: z.string().trim().min(1).max(2_000).transform(redactedText).optional(),
    /** A Published chat to continue; a new one is started when omitted. */
    threadId: uuid.optional(),
    /** Published chats: the dashboard this chat sits beside and edits. */
    dashboardId: uuid.optional(),
    /** Draft chats: whether edits wait for approval (the default) or apply directly. */
    approval: z.enum(["ask", "auto"]).default("ask"),
    /** Datasets the member @mentioned, by name. */
    mentions: z
      .array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/))
      .max(10)
      .optional(),
    /** Published chats: a step of an earlier answer the member flagged as wrong. */
    flag: z
      .object({
        answerId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
        partId: z.string().max(200).optional(),
        reason: z.string().trim().max(200).transform(redactedText).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

/** The body as text, or null once it exceeds MAX_BODY_BYTES (declared, or counted while streaming). */
async function readBody(request: Request) {
  try {
    return await readBoundedBody(request, MAX_BODY_BYTES);
  } catch (error) {
    // Anything else unreadable is not a valid message.
    return error instanceof RequestBodyTooLargeError ? null : "";
  }
}

const READ_ONLY = "This project is managed by code deploys. The AI draft is read-only.";

const BUSY = "The assistant is still replying in this chat. Wait for it to finish.";

/**
 * One chat turn, streamed as NDJSON. With a draft selected it edits that
 * draft, in the member's one chat there; otherwise it is a Published chat,
 * which reads the published model and offers drafts for changes.
 */
export async function POST(request: Request) {
  // The platform's clock starts with the request, so the turn's deadline does too: the work
  // before the turn (a draft's schema discovery, reading the live release) spends it as well.
  const deadline = AbortSignal.timeout(TURN_DEADLINE_MS);
  const auth = await authorizeSemanticDraftRequest(request, true, "chat:ask");
  if (auth.response) return auth.response;
  const { anthropicApiKey: apiKey, assistantModel } = serverEnvironment();
  if (!apiKey) return json({ error: assistantNotConfiguredMessage() }, 503);

  const raw = await readBody(request);
  if (raw === null) return json({ error: "The message is too long." }, 413);
  let body: unknown = null;
  try {
    body = JSON.parse(raw);
  } catch {}
  const parsed = chatSchema.safeParse(body);
  if (!parsed.success) return json({ error: "Send a valid message." }, 400);
  const owner = { projectId: auth.target.project.id, userId: auth.userId };
  const scope = { projectId: auth.target.project.id };
  if (auth.draftId && parsed.data.dashboardId)
    return json({ error: "Dashboards are edited from Production, not a draft." }, 400);
  // One request-log entry per turn, with no prompt or reply in it.
  const log = startAssistantRequestLog({
    projectId: auth.target.project.id,
    surface: "cloud-chat",
    actor: { kind: "member", userId: auth.userId },
    draftId: auth.draftId ?? null,
    threadId: parsed.data.threadId ?? null,
  });

  // The plan's AI credit comes before the draft: creating one runs schema
  // discovery against the customer's ClickHouse, which a refused request must not.
  const organizationId = auth.context.organization.id;
  // Refused turns are logged as rejected, with why: a plan-limit refusal by its plan code.
  const refused = await (async () => {
    try {
      if ((await readManagedBy(auth.target.project.id)) === "code")
        return { response: json({ error: READ_ONLY }, 409), code: "project-read-only" };
      const refusal = await checkAiCredit(organizationId);
      return refusal
        ? { response: json(planLimitBody(refusal), PLAN_LIMIT_STATUS), code: refusal.code }
        : null;
    } catch (error) {
      return {
        response: draftErrorResponse(error, "start the conversation"),
        code: "start-failed",
      };
    }
  })();
  if (refused) return log.reject(refused.response, refused.code);

  let mode: ChatMode;
  // Production: the live release, read once for both get_model and run_query.
  let live: Promise<MemberContract | undefined> | undefined;
  /** The same release unnarrowed, which only the gateway reads. */
  let whole: Promise<ActiveDeploymentContract | undefined> | undefined;
  let thread: AssistantThread | null;
  let draft: SemanticDraft | null = null;
  let staging: DraftDeploymentContract | undefined;
  let draftTools: DraftSession["context"] = {};
  try {
    if (auth.draftId) {
      const session = await openDraftSession({
        target: auth.target,
        organizationId: auth.context.organization.id,
        userId: auth.userId,
        draftId: auth.draftId,
        approval: parsed.data.approval,
      });
      draft = session.draft;
      if (draft.archived) return log.reject(json({ error: READ_ONLY }, 409), "draft-archived");
      staging = session.staging;
      live = session.live;
      mode = session.mode;
      draftTools = session.context;
      thread = await ensureDraftThread(owner, auth.draftId);
    } else {
      // What this member may see of what is live: everything the chat knows starts from it.
      whole = readActiveDeploymentContract(auth.target.target);
      live = whole.then((active) => memberContract(owner, active));
      const published = await publishedMode(auth.target, live);
      mode = published;
      // The dashboard open beside the chat is what a change applies to by default.
      // Only the owner's: one shared with them, or gone, is just not context (0022 §5).
      if (parsed.data.dashboardId && published.kind === "published") {
        const { readDashboard } = await import("@/lib/dashboards/store");
        const dashboard = await readDashboard(owner, parsed.data.dashboardId);
        if (dashboard?.mine)
          mode = { ...published, dashboard: { id: dashboard.id, title: dashboard.title } };
      }
      const threadId =
        parsed.data.threadId ?? (await createPublishedThread(owner, parsed.data.message));
      thread = await readThread(owner, threadId);
      if (thread?.kind !== "published") thread = null;
    }
  } catch (error) {
    return log.reject(draftErrorResponse(error, "start the conversation"), "start-failed");
  }
  if (!thread)
    return log.reject(json({ error: "This chat no longer exists." }, 404), "thread-not-found");
  log.setThread(thread.id);
  // The turn builds on the transcript the claim holds, not the read above.
  const claimed = await claimTurn(owner, thread.id);
  if (!claimed) return log.reject(json({ error: BUSY }, 409), "thread-busy");
  thread = { ...thread, ...claimed };
  try {
    // Decision 0022: a member who may read across customers queries tenant-scoped datasets.
    if (mode.kind !== "embed")
      mode = { ...mode, allCustomers: can(auth.context.membership.role, "data:all-customers") };
    // Analysts can't edit the model: a missing metric becomes a request to the team.
    // Nor can a Developer who can't see all of it.
    if (
      mode.kind === "published" &&
      (!can(auth.context.membership.role, "deployment:publish") || (await live)?.limitedForMember)
    )
      mode = { ...mode, modelChanges: "request" };
    // A flagged step of the member's own earlier answer; this turn diagnoses it. A flag on
    // an answer they can't read (another member's, or gone) is dropped: the turn runs as usual.
    if (mode.kind === "published" && parsed.data.flag) {
      const flag = parsed.data.flag;
      const flagged = await readRecordByAnswer(owner, flag.answerId).catch(() => null);
      if (flagged)
        mode = {
          ...mode,
          flag: {
            answerId: flag.answerId,
            recordId: flagged.id,
            ...(flag.partId ? { partId: flag.partId } : {}),
            ...(flag.reason ? { reason: flag.reason } : {}),
            record: projectRecord(flagged, flag.answerId, { scores: true }),
          },
        };
    }
    // With approval on, the turn proposes on top of what is still waiting for a decision.
    if (mode.kind === "draft" && mode.approval === "ask" && draft)
      mode = { ...mode, base: stagedContract(draft.contract, claimed.entries) };
  } catch (error) {
    // The turn never started: free the chat now, not when the claim expires.
    await releaseTurn(owner, thread.id, claimed.claim).catch(() => undefined);
    return log.reject(draftErrorResponse(error, "start the conversation"), "start-failed");
  }

  // The turn record: what this turn did, with content, kept as long as the thread.
  const active = mode.kind === "published" && live ? await live.catch(() => undefined) : undefined;
  const recorder = createTurnRecorder({
    projectId: auth.target.project.id,
    surface: mode.kind === "draft" ? "draft" : "published",
    actor: { kind: "member", userId: auth.userId },
    assistantRequestId: log.requestId,
    draftId: auth.draftId ?? null,
    release: active
      ? { identity: active.releaseIdentity, activationRevision: active.activationRevision }
      : null,
    context: {
      role: auth.context.membership.role,
      ...(active
        ? {
            release: {
              identity: active.releaseIdentity,
              activationRevision: active.activationRevision,
            },
          }
        : {}),
    },
  });

  // The turn belongs to the server, not the connection: closing the tab or refreshing must not
  // stop it. Its queries get the member's trace, without the browser request's abort signal.
  const traceparent = request.headers.get("traceparent");
  const turnRequest = new Request(request.url, {
    headers: traceparent ? { traceparent } : {},
  });
  const events = loggedTurn(
    runThreadTurn({
      client: new Anthropic({ apiKey }),
      owner,
      thread,
      mode,
      organizationId: auth.context.organization.id,
      // Published Q&A uses Sonnet; onboarding, draft edits and flagged fixes stay on Opus.
      model: mode.kind === "published" && !mode.flag ? PUBLISHED_ASSISTANT_MODEL : assistantModel,
      text: parsed.data.message,
      displayText: parsed.data.displayText,
      mentions: parsed.data.mentions,
      claim: claimed.claim,
      ...(mode.kind === "draft" && staging
        ? {
            runQuery: memberRunQuery({
              request: turnRequest,
              member: { userId: auth.userId },
              target: auth.target.target,
              draftId: auth.draftId!,
              readActive: async () => staging,
            }),
          }
        : {}),
      ...(mode.kind === "published"
        ? {
            runQuery: async (dataset, query) => {
              const outcome = await memberRunQuery({
                request: turnRequest,
                member: { userId: auth.userId },
                target: auth.target.target,
                ...(whole ? { readActive: () => whole! } : {}),
              })(dataset, query);
              if (outcome.ok) {
                // Product activation is best effort and never waited for: a tracking
                // outage, or a slow one, must not fail or hold up a successful query.
                void recordProjectActivationEvent({
                  projectId: auth.target.project.id,
                  milestone: "cloud_first_query_succeeded",
                  source: "cloud_chat",
                  eventKey: log.requestId,
                  releaseIdentity: active?.releaseIdentity,
                }).catch((activationError: unknown) => {
                  console.error("Could not record the project's first query.", {
                    name: (activationError as Error)?.name,
                  });
                });
                await recordOnboardingEvent(auth.context.organization.id, {
                  step: "answer",
                  event: "completed",
                });
              }
              return outcome;
            },
            dashboards: dashboardToolCallbacks({
              scope,
              userId: auth.userId,
              allCustomers: can(auth.context.membership.role, "data:all-customers"),
              readContract: async () =>
                (await (live ??= readMemberContract(owner, auth.target.target)))?.deployment ??
                null,
              threadId: thread.id,
            }),
          }
        : draftTools),
      trace: log.trace,
      recorder,
      signal: deadline,
    }),
    log,
  );
  // The browser only listens. When it goes away the turn runs on and stores itself; a reload
  // shows it in progress and follows it to the end. With Redis, the turn is also published so a
  // reload can rejoin it as it streams.
  return detachedTurnResponse({
    events,
    streamId: turnStreamId(thread.id, claimed.claim),
    onError: (error) => console.error("Semantic draft chat turn failed.", error),
  });
}

/**
 * Rejoins the turn running in this chat (the draft's chat, or a Published chat
 * by `?threadId=`): its events from the start, then live, as NDJSON. 204 when
 * nothing is running or it can't be rejoined (no Redis): the chat then follows
 * the turn's stored checkpoints.
 */
export async function GET(request: Request) {
  const auth = await authorizeSemanticDraftRequest(request, false, "chat:ask");
  if (auth.response) return auth.response;
  const owner = { projectId: auth.target.project.id, userId: auth.userId };
  try {
    const threadId = uuid.safeParse(new URL(request.url).searchParams.get("threadId")).data;
    const thread = auth.draftId
      ? await readDraftThread(owner, auth.draftId)
      : threadId
        ? await readThread(owner, threadId, new Date(), false)
        : null;
    return await resumeTurnResponse(thread);
  } catch (error) {
    return draftErrorResponse(error, "rejoin the reply");
  }
}

/**
 * Stops the turn running in this chat (the draft's chat, or a Published chat
 * by `?threadId=`). It keeps what the turn did so far, marked stopped.
 */
export async function DELETE(request: Request) {
  const auth = await authorizeSemanticDraftRequest(request, true, "chat:ask");
  if (auth.response) return auth.response;
  const owner = { projectId: auth.target.project.id, userId: auth.userId };
  try {
    const threadId = auth.draftId
      ? (await readDraftThread(owner, auth.draftId))?.id
      : uuid.safeParse(new URL(request.url).searchParams.get("threadId")).data;
    if (!threadId) return json({ stopped: false });
    return json({ stopped: await stopTurn(owner, threadId) });
  } catch (error) {
    return draftErrorResponse(error, "stop the assistant");
  }
}
