import Anthropic from "@anthropic-ai/sdk";
import type { ProtocolDeploymentReleaseTarget } from "@hypequery/protocol";
import { projectProtocolTarget, protocolNameOfTarget } from "@/lib/projects/protocol-target";
import { z } from "zod";
import type { ActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import { serverEnvironment } from "@/lib/config/server-environment";
import type { EmbedAuthentication } from "@/lib/embed-tokens/authenticate";
import { authenticateEndUserRequest, refuseEndUserRequest } from "@/lib/end-user-auth/request";
import { readBoundedBody, RequestBodyTooLargeError } from "@/lib/http/bounded-body";
import { redactedText } from "@/lib/privacy/redact-secrets";
import { executorSupports } from "@/lib/execution/executor-capabilities";
import { datasetEndpointPath, embedChatCatalog } from "./catalog";
import type { MeteredResponse } from "@/lib/billing/ai-credit";
import type { CreditSubject } from "@/lib/billing/ai-credit-store";
import { creditMeter } from "@/lib/billing/credit-meter";
import type { PlanLimitRefusal } from "@/lib/billing/plan-limits";
import { EMBED_CHAT_MODELS, embedChatSystemPrompt } from "./loop";
import { runEmbedThreadTurn } from "./turn";
import { datasetShape, queryOutcome, type AnswerQuery } from "@/lib/analyses/run-query";
import { queryFeaturesFor } from "@/lib/analyses/query-features";
import { renderThread } from "./render";
import { gatewayQuery } from "./gateway-query";
import { resumeTurnBody, turnResponseBody, turnStreamId } from "@/lib/chat/turn-stream";
import { detachedTurnResponse, resumeTurnResponse } from "@/lib/chat/turn-run";
import { TURN_DEADLINE_MS } from "@/lib/chat/turn-limits";
import { modelHistory } from "./request-ids";
import { admitEmbedMessage } from "./admission";
import { threadAccessKey, type ThreadOwner } from "./thread-access";
import type * as Store from "./store";
import type * as UsageStore from "./usage-store";
import type * as AnalysesStore from "@/lib/analyses/store";
import type { CustomerContextNotes } from "@/lib/customer-context/prompt";
import { analysisToolCallbacks } from "./analysis-callbacks";
import { pageFilterContext } from "./page-filters";
import { tileFilterSchema } from "@/lib/analyses/document";
import { EMBED_USAGE_LIMIT_CODE } from "@hypequery/embed/internal/protocol";
import type { EmbedLimits } from "@/lib/embed-access/types";
import {
  EMBED_CHAT_UNAVAILABLE,
  EMBED_USAGE_LIMIT_MESSAGES,
  retryAfterSeconds,
  tokenOverage,
  type EmbedUsageLimit,
} from "./limits";
import {
  loggedTurn,
  startAssistantRequestLog,
  type AssistantRecorderDependencies,
} from "@/lib/request-logs/assistant-recorder";
import { usageSubjectHash } from "@/lib/usage-metering/subject";
import { createTurnRecorder, type TurnRecordSink } from "@/lib/chat-record/recorder";
import {
  endUserFeedbackSchema,
  fileEndUserFeedback,
  type EndUserFeedbackDependencies,
} from "./feedback";

const noStore = { "Cache-Control": "no-store" };
const idSchema = z.string().uuid();
/** Postgres can't store NUL in text or jsonb; refuse it up front. */
const noNul = (value: string) => !value.includes("\u0000");
// Pasted credentials are redacted before the thread or the model sees them.
const createSchema = z
  .object({
    title: z.string().trim().min(1).max(120).refine(noNul).transform(redactedText).optional(),
  })
  .strict();
const messageSchema = z
  .object({
    text: z.string().trim().min(1).max(4_000).refine(noNul).transform(redactedText),
    /** The dashboard open beside the chat, if any. */
    dashboardId: z.string().uuid().optional(),
    /** The host page's filters (decision 0015 §4): they narrow, through declared filters only. */
    pageFilters: z.array(tileFilterSchema).max(10).optional(),
  })
  .strict();

function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: noStore });
}
const error = (status: number, code: string, message: string) =>
  json({ error: { code, message } }, status);
const notFound = () => error(404, "HQ_CLOUD_THREAD_NOT_FOUND", "Thread not found.");
/** Every embedded chat limit refuses with one code; `limit` says which. */
const usageLimit = (limit: EmbedUsageLimit, now: Date) =>
  Response.json(
    {
      error: {
        code: EMBED_USAGE_LIMIT_CODE,
        message: EMBED_USAGE_LIMIT_MESSAGES[limit],
        limit,
      },
    },
    {
      status: 429,
      headers: { ...noStore, "Retry-After": String(retryAfterSeconds(limit, now)) },
    },
  );

export interface ThreadsDependencies {
  readonly authenticate?: (
    request: Request,
    target: ProtocolDeploymentReleaseTarget,
  ) => Promise<EmbedAuthentication>;
  readonly store?: typeof Store;
  /** Message reservations and token counts. */
  readonly usageStore?: typeof UsageStore;
  readonly readContract?: (
    target: ProtocolDeploymentReleaseTarget,
  ) => Promise<ActiveDeploymentContract | undefined>;
  readonly readPermissionSet?: (
    projectId: string,
    permissionSetId: string,
  ) => Promise<{
    readonly modelTier: "standard" | "premium";
    readonly limits: Partial<EmbedLimits>;
  } | null>;
  readonly client?: Pick<Anthropic, "beta"> | null;
  /** Runs one dataset query as the end user, through the gateway. */
  readonly runQuery?: (
    request: Request,
    target: ProtocolDeploymentReleaseTarget,
    path: string,
    body: unknown,
  ) => Promise<Response>;
  /** The all-customers note and this tenant's own note. */
  readonly readCustomerContext?: (owner: {
    readonly projectId: string;
    readonly tenantKey: string;
  }) => Promise<CustomerContextNotes>;
  readonly now?: () => Date;
  readonly analysesStore?: typeof AnalysesStore;
  /** Keeps the turn running after the response ends (Next's `after`). */
  readonly after?: (task: Promise<unknown>) => void;
  /** The response body for a turn, resumable when Redis is configured. */
  readonly turnBody?: typeof turnResponseBody;
  readonly resumeTurn?: typeof resumeTurnBody;
  /** Records each response's provider cost as AI credit; `creditMeter` by default. */
  readonly meter?: (subject: CreditSubject) => (response: MeteredResponse) => Promise<void>;
  /** The organisation's AI credit admission; `checkAiCredit` when omitted. */
  readonly checkAiCredit?: (organizationId: string, now: Date) => Promise<PlanLimitRefusal | null>;
  /** Where the turn's request-log entry is written. */
  readonly assistantLog?: AssistantRecorderDependencies;
  /** Where the turn record is written; Postgres when omitted. */
  readonly turnRecord?: { readonly sink?: TurnRecordSink };
  /** "Report a problem" on an answer; Postgres when omitted. */
  readonly feedback?: EndUserFeedbackDependencies;
}

async function readJson<T>(request: Request, schema: z.ZodType<T>): Promise<T | Response> {
  try {
    const parsed = schema.safeParse(
      JSON.parse((await readBoundedBody(request, 16 * 1024)) || "{}"),
    );
    return parsed.success
      ? parsed.data
      : error(400, "HQ_CLOUD_THREAD_REQUEST_INVALID", "The request body is invalid.");
  } catch (cause) {
    return cause instanceof RequestBodyTooLargeError
      ? error(413, "HQ_CLOUD_THREAD_REQUEST_TOO_LARGE", "The message is too long.")
      : error(400, "HQ_CLOUD_THREAD_REQUEST_INVALID", "Send a JSON body.");
  }
}

/**
 * End users' chat threads (decision 0015 §5, §9), behind end-user
 * tokens: list, create, read, delete, and send a message, which streams the
 * assistant's turn as NDJSON. Threads are held here; the browser only ever
 * sends new text.
 */
export async function handleThreadsRequest(
  request: Request,
  /** The live gateway target the URL names (`liveGatewayTarget`). */
  requestedTarget: ProtocolDeploymentReleaseTarget,
  path: readonly string[],
  dependencies: ThreadsDependencies = {},
): Promise<Response> {
  // A turn stops itself before the gateway route's limit, so its claim is freed. The clock
  // starts with the request, as the platform's does: the work before the turn spends it too.
  const deadline = AbortSignal.timeout(TURN_DEADLINE_MS);
  let target: ProtocolDeploymentReleaseTarget;
  try {
    const protocolName = protocolNameOfTarget(requestedTarget);
    if (protocolName === null) throw new Error("Not a project target.");
    target = projectProtocolTarget(protocolName);
  } catch {
    return notFound();
  }
  const endUser = await (dependencies.authenticate ?? authenticateEndUserRequest)(request, target);
  if (!endUser.ok) return refuseEndUserRequest(endUser, request);

  const store = dependencies.store ?? (await import("./store"));
  const now = dependencies.now ?? (() => new Date());
  const owner = {
    projectId: endUser.credential.projectId,
    tenantKey: endUser.tenantId,
    subject: endUser.subject,
  };
  // Threads hold the rows their queries returned: they open only under the
  // access they were written with. Analyses store queries, not rows.
  const threads: ThreadOwner = {
    ...owner,
    accessKey: threadAccessKey(endUser.permissionSet.id, endUser.constraints),
  };

  if (path.length === 0) {
    if (request.method === "GET") {
      const [listed, retentionDays] = await Promise.all([
        store.listThreads(threads, now()),
        store.threadRetentionDays(owner.projectId),
      ]);
      return json({ threads: listed, retentionDays });
    }
    if (request.method === "POST") {
      const body = await readJson(request, createSchema);
      if (body instanceof Response) return body;
      if ((await store.countLiveThreads(owner, now())) >= store.MAX_THREADS_PER_OWNER) {
        return error(
          409,
          "HQ_CLOUD_THREAD_LIMIT",
          "You have too many conversations. Delete some to start another.",
        );
      }
      return json({ thread: await store.createThread(threads, body.title ?? "New chat") }, 201);
    }
    return error(405, "HQ_CLOUD_METHOD_NOT_ALLOWED", "Method not allowed.");
  }

  // "Report a problem" on one of the end user's own answers, to the project's Inbox.
  if (path.length === 1 && path[0] === "feedback") {
    if (request.method !== "POST")
      return error(405, "HQ_CLOUD_METHOD_NOT_ALLOWED", "Method not allowed.");
    const body = await readJson(request, endUserFeedbackSchema);
    if (body instanceof Response) return body;
    const filed = await fileEndUserFeedback(
      {
        projectId: owner.projectId,
        tenantId: owner.tenantKey,
        subjectHash: usageSubjectHash(owner.projectId, owner.tenantKey, owner.subject),
      },
      body,
      dependencies.feedback,
    );
    if (filed.ok) return json({ received: true }, 201);
    if (filed.reason === "not-found") return notFound();
    return Response.json(
      {
        error: {
          code: "HQ_CLOUD_FEEDBACK_RATE_LIMITED",
          message: "You've sent a lot of reports. Try again later.",
        },
      },
      { status: 429, headers: { ...noStore, "Retry-After": String(filed.retryAfterSeconds) } },
    );
  }

  const id = idSchema.safeParse(path[0]);
  if (!id.success) return notFound();
  if (path.length === 1) {
    if (request.method === "GET") {
      const thread = await store.readThread(threads, id.data, now());
      if (!thread) return notFound();
      return json({
        thread: {
          id: thread.id,
          title: thread.title,
          lastActivityAt: thread.lastActivityAt,
          items: renderThread(thread.messages),
          // A reply is still running; the items hold what it stored so far.
          running: thread.running,
        },
      });
    }
    if (request.method === "DELETE") {
      return (await store.deleteThread(threads, id.data)) ? json({ deleted: true }) : notFound();
    }
    return error(405, "HQ_CLOUD_METHOD_NOT_ALLOWED", "Method not allowed.");
  }
  // Rejoins the running reply: its events from the start, then live. 204 when there's
  // nothing to rejoin (none running, or no Redis): the chat polls the thread instead.
  if (path.length === 2 && path[1] === "stream" && request.method === "GET") {
    return resumeTurnResponse(
      await store.readThread(threads, id.data, now()),
      dependencies.resumeTurn,
    );
  }
  // Stops the running reply, keeping what it stored so far.
  if (path.length === 2 && path[1] === "stop" && request.method === "POST")
    return json({ stopped: await store.stopTurn(threads, id.data, now()) });
  if (path.length !== 2 || path[1] !== "messages" || request.method !== "POST") return notFound();

  const body = await readJson(request, messageSchema);
  if (body instanceof Response) return body;
  // One request-log entry per turn: the end user by pseudonym only,
  // and nothing they asked or were told.
  const log = startAssistantRequestLog(
    {
      projectId: owner.projectId,
      surface: "embedded-chat",
      actor: {
        kind: "end-user",
        credentialId: endUser.credential.credentialId,
        subjectHash: usageSubjectHash(owner.projectId, owner.tenantKey, owner.subject),
      },
      tenantId: owner.tenantKey,
      threadId: id.data,
    },
    dependencies.assistantLog,
  );
  let thread = await store.readThread(threads, id.data, now());
  if (!thread) return log.reject(notFound(), "HQ_CLOUD_THREAD_NOT_FOUND");
  const threadFull = () =>
    error(
      409,
      "HQ_CLOUD_THREAD_FULL",
      "This conversation is full. Start a new one to keep asking.",
    );
  if (thread.messageCount >= store.MAX_THREAD_MESSAGES)
    return log.reject(threadFull(), "HQ_CLOUD_THREAD_FULL");

  const readPermissionSet =
    dependencies.readPermissionSet ??
    (async (projectId: string, permissionSetId: string) =>
      (await import("@/lib/embed-access/store")).readEmbedPermissionSet(
        projectId,
        permissionSetId,
      ));
  const permissionSet = await readPermissionSet(owner.projectId, endUser.permissionSet.id);
  if (!permissionSet) {
    const refusal = refuseEndUserRequest(
      {
        ok: false,
        reason: "tenant-forbidden",
        refusal: {
          code: "HQ_CLOUD_ACCESS_PERMISSION_SET_MISSING",
          projectId: owner.projectId,
          credentialId: endUser.credential.credentialId,
          tenantId: endUser.tenantId,
          subject: endUser.subject,
        },
      },
      request,
    );
    return log.reject(await refusal, "HQ_CLOUD_ACCESS_PERMISSION_SET_MISSING");
  }

  const client =
    dependencies.client === undefined
      ? (() => {
          const apiKey = serverEnvironment().anthropicApiKey;
          return apiKey ? new Anthropic({ apiKey }) : null;
        })()
      : dependencies.client;
  if (!client)
    return log.reject(
      error(
        EMBED_CHAT_UNAVAILABLE.status,
        EMBED_CHAT_UNAVAILABLE.code,
        EMBED_CHAT_UNAVAILABLE.message,
      ),
      EMBED_CHAT_UNAVAILABLE.code,
    );
  const readContract =
    dependencies.readContract ??
    (await import("@/lib/control-plane/active-contract")).readActiveDeploymentContract;
  const active = await readContract(target);
  if (!active)
    return log.reject(
      error(503, "HQ_CLOUD_GATEWAY_NO_ACTIVE_RELEASE", "No published data model is available."),
      "HQ_CLOUD_GATEWAY_NO_ACTIVE_RELEASE",
    );
  const catalog = embedChatCatalog(
    active.deployment,
    endUser.principal,
    endUser.permissionSet.datasets,
    { relationshipMeasures: await executorSupports("relationship-measures") },
  );
  // Checked before the turn is claimed, so a bad page filter costs nothing.
  const page = body.pageFilters?.length ? pageFilterContext(body.pageFilters, catalog) : null;
  if (page && !page.ok)
    return log.reject(
      error(
        400,
        "HQ_CLOUD_EMBED_PAGE_FILTER_INVALID",
        "A page filter isn't one this embed offers.",
      ),
      "HQ_CLOUD_EMBED_PAGE_FILTER_INVALID",
    );

  // One turn per thread at a time, claimed before anything costs money. The claim's time
  // identifies this turn: Stop releases it, and writes under it fail afterwards.
  const claim = now();
  const baseCount = await store.claimTurn(threads, id.data, claim);
  if (baseCount === null) {
    return log.reject(
      error(409, "HQ_CLOUD_THREAD_BUSY", "A reply is already in progress in this conversation."),
      "HQ_CLOUD_THREAD_BUSY",
    );
  }
  /** Frees this turn's claim, never a newer turn's. */
  const release = () => store.releaseTurn(threads, id.data, claim).catch(() => undefined);
  let events: AsyncIterable<unknown>;
  // Until the run takes the claim over (it frees the claim when it ends), anything that refuses
  // or throws frees it here, or the thread stays busy until the claim expires.
  try {
    const refuse = async (response: Response, code: string) => {
      await release();
      return log.reject(response, code);
    };
    // Another turn may have finished between the read above and the claim. Nothing else can
    // store one now, so what is read here is what this turn answers from.
    if (thread.messageCount !== baseCount) {
      thread = await store.readThread(threads, id.data, now());
      if (!thread) return await refuse(notFound(), "HQ_CLOUD_THREAD_NOT_FOUND");
      if (thread.messageCount >= store.MAX_THREAD_MESSAGES)
        return await refuse(threadFull(), "HQ_CLOUD_THREAD_FULL");
    }
    // AI credit and the tenant's token cap, then the message reserved: the same
    // admission as MCP's `ask`.
    const admitted = await admitEmbedMessage(owner, permissionSet.limits, now, dependencies);
    if (!admitted.ok) {
      switch (admitted.refusal) {
        case "not-found":
          return refuse(notFound(), "HQ_CLOUD_THREAD_NOT_FOUND");
        // The provider's plan: the end user is told only that the assistant is
        // unavailable. Its log entry keeps the plan's code: Logs is the provider's.
        case "unavailable":
          return refuse(
            error(
              EMBED_CHAT_UNAVAILABLE.status,
              EMBED_CHAT_UNAVAILABLE.code,
              EMBED_CHAT_UNAVAILABLE.message,
            ),
            admitted.code,
          );
        case "usage-limit":
          return refuse(
            usageLimit(admitted.limit, now()),
            `${EMBED_USAGE_LIMIT_CODE}:${admitted.limit}`,
          );
      }
    }
    const { organizationId, caps, metering } = admitted;
    const tenant = { projectId: owner.projectId, tenantKey: owner.tenantKey };

    const allowed = new Set(Object.keys(endUser.permissionSet.datasets));
    const runQuery = dependencies.runQuery ?? gatewayQuery;
    const analysesStore = dependencies.analysesStore ?? (await import("@/lib/analyses/store"));
    const open = body.dashboardId
      ? await analysesStore.readAnalysis(owner, body.dashboardId)
      : null;
    // Only this project's all-customers note and this caller's own tenant's note: the tenant
    // is the verified token's, never a request field.
    const customerContext = await (
      dependencies.readCustomerContext ??
      (await import("@/lib/customer-context/store")).readCustomerContext
    )({ projectId: owner.projectId, tenantKey: owner.tenantKey });
    // The turn belongs to the server, not the connection: a reload or a closed tab must not stop
    // it. Queries keep the end user's token and trace, without the browser's abort signal.
    const turnRequest = new Request(request.url, { headers: request.headers });
    events = loggedTurn(
      runEmbedThreadTurn({
        store,
        threads,
        threadId: id.data,
        claim,
        baseCount,
        deadline,
        chat: {
          analyses: analysisToolCallbacks({
            owner,
            permission: endUser.permissionSet.datasets,
            deployment: active.deployment,
            store: analysesStore,
          }),
          ...(open ? { openDashboard: { id: open.id, title: open.title } } : {}),
          client,
          model: EMBED_CHAT_MODELS[permissionSet.modelTier],
          system: embedChatSystemPrompt(catalog, customerContext),
          ...(page ? { pageFilterNote: page.note } : {}),
          // Stored turns as the Messages API takes them: the app's request IDs come off.
          history: thread.messages.map(modelHistory),
          text: body.text,
          runQuery: async (dataset, query) => {
            const endpoint = allowed.has(dataset)
              ? datasetEndpointPath(active.deployment, dataset)
              : null;
            if (!endpoint)
              return {
                ok: false,
                status: 404,
                message: `There is no dataset named "${dataset}" in the catalog.`,
              };
            // Page filters narrow what runs, not what is stored: the answer keeps
            // the query as asked, and each page adds its own filters when it shows it.
            const narrowed = page ? page.narrow(dataset, query as AnswerQuery) : query;
            return queryOutcome(await runQuery(turnRequest, target, endpoint, narrowed));
          },
          shapeOf: (dataset) => datasetShape(active.deployment, dataset),
          queryFeatures: queryFeaturesFor(active.deployment),
          countTokens: async (tokens) =>
            tokenOverage(await metering.addChatTokens(tenant, organizationId, tokens, now()), caps),
          meter: (dependencies.meter ?? creditMeter)({
            organizationId,
            projectId: owner.projectId,
            surface: "embed",
            operation: "reply",
            tenantKey: owner.tenantKey,
          }),
          trace: log.trace,
          // Embedded turns are recorded the same way; the end user never reads it.
          recorder: createTurnRecorder(
            {
              projectId: owner.projectId,
              surface: "embed",
              actor: {
                kind: "end-user",
                credentialId: endUser.credential.credentialId,
                subjectHash: usageSubjectHash(owner.projectId, owner.tenantKey, owner.subject),
              },
              tenantId: owner.tenantKey,
              assistantRequestId: log.requestId,
              release: {
                identity: active.releaseIdentity,
                activationRevision: active.activationRevision,
              },
            },
            dependencies.turnRecord?.sink ? { sink: dependencies.turnRecord.sink } : {},
          ),
        },
      }),
      log,
    );
  } catch (cause) {
    await release();
    log.trace.fail("start-failed");
    await log.finish({ status: 500 });
    throw cause;
  }
  // The browser only listens; the turn runs on and stores itself whether or not it does. With
  // Redis, the reply is also published so a reload or remount can rejoin it as it streams.
  return detachedTurnResponse({
    events,
    streamId: turnStreamId(id.data, claim),
    ...(dependencies.after ? { schedule: dependencies.after } : {}),
    ...(dependencies.turnBody ? { turnBody: dependencies.turnBody } : {}),
    onError: (cause) => console.error("Embedded chat turn failed.", cause),
  });
}
