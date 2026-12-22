import Anthropic from "@anthropic-ai/sdk";
import type { CloudSemanticExecutionPrincipal } from "@hypequery-app/execution-contract";
import type { ChartSpec } from "@hypequery/embed/internal/protocol";
import { datasetShape, queryOutcome } from "@/lib/analyses/run-query";
import { queryFeaturesFor } from "@/lib/analyses/query-features";
import type { CreditSubject } from "@/lib/billing/ai-credit-store";
import type { MeteredResponse } from "@/lib/billing/ai-credit";
import { creditMeter } from "@/lib/billing/credit-meter";
import { TURN_DEADLINE_MS } from "@/lib/chat/turn-limits";
import { serverEnvironment } from "@/lib/config/server-environment";
import { executorSupports } from "@/lib/execution/executor-capabilities";
import type { ActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import type { CustomerContextNotes } from "@/lib/customer-context/prompt";
import type { EmbedLimits, EmbedPermissionSetDatasets } from "@/lib/embed-access/types";
import type { EmbedConstraint } from "@/lib/embed-tokens/constraints";
import {
  loggedTurn,
  startAssistantRequestLog,
  type AssistantRecorderDependencies,
} from "@/lib/request-logs/assistant-recorder";
import { usageSubjectHash } from "@/lib/usage-metering/subject";
import { admitEmbedMessage, type EmbedMessageAdmissionDependencies } from "./admission";
import { datasetEndpointPath, embedChatCatalog } from "./catalog";
import { EMBED_CHAT_UNAVAILABLE, tokenOverage, type EmbedUsageLimit } from "./limits";
import { EMBED_CHAT_MODELS, embedChatSystemPrompt, runEmbedChatTurn } from "./loop";

/** An end user the app has already authenticated (MCP), as `ask` acts for them. */
export interface AskEndUser {
  readonly projectId: string;
  /** The server credential their token acts under. */
  readonly credentialId: string;
  readonly tenantKey: string;
  readonly subject: string;
  readonly principal: CloudSemanticExecutionPrincipal;
  readonly permissionSetId: string;
  readonly permission: EmbedPermissionSetDatasets;
  readonly constraints: readonly EmbedConstraint[];
}

/** One answer card, with the rows it was drawn from. */
export type AskAnswer = {
  readonly title: string;
  readonly dataset: string;
  readonly chart: ChartSpec;
  readonly rowCount: number;
  readonly rows: readonly Record<string, unknown>[];
  /** The request-history row the rows came from. */
  readonly requestId?: string;
};

export type AskOutcome =
  | {
      readonly ok: true;
      readonly text: string;
      readonly answers: readonly AskAnswer[];
      /** Why the reply stopped before it was finished, when it did. Safe to show the end user. */
      readonly notice?: string;
    }
  | { readonly ok: false; readonly refusal: "usage-limit"; readonly limit: EmbedUsageLimit }
  | {
      readonly ok: false;
      readonly refusal: "not-found" | "forbidden" | "unavailable" | "failed";
      /** Safe to show the end user. */
      readonly message: string;
    };

export interface AskDependencies extends EmbedMessageAdmissionDependencies {
  readonly readPermissionSet?: (
    projectId: string,
    permissionSetId: string,
  ) => Promise<{
    readonly modelTier: "standard" | "premium";
    readonly limits: Partial<EmbedLimits>;
  } | null>;
  readonly client?: Pick<Anthropic, "beta"> | null;
  /** Runs one dataset query as the end user (`handleEndUserExecuteRequest` by default). */
  readonly runQuery?: (path: string, body: unknown) => Promise<Response>;
  readonly readCustomerContext?: (owner: {
    readonly projectId: string;
    readonly tenantKey: string;
  }) => Promise<CustomerContextNotes>;
  readonly meter?: (subject: CreditSubject) => (response: MeteredResponse) => Promise<void>;
  readonly assistantLog?: AssistantRecorderDependencies;
  readonly now?: () => Date;
}

/**
 * One question to the managed embedded assistant, without a thread (MCP's
 * `ask`): the same model, prompt, catalog, tools and limits as a turn
 * in the embed's chat (`handleThreadsRequest`), counted as one message
 * against the end user's and the tenant's daily limits. Nothing is
 * stored but the request log and metering: no thread, so no rows outlive the
 * call. Returns the reply's text and each answer card with its rows.
 */
export async function askEmbeddedAssistant(
  input: {
    readonly endUser: AskEndUser;
    readonly snapshot: ActiveDeploymentContract;
    readonly question: string;
    /** The MCP request: its URL and trace are the queries' base. */
    readonly request: Request;
    readonly target: import("@hypequery/protocol").ProtocolDeploymentReleaseTarget;
    readonly signal?: AbortSignal;
  },
  dependencies: AskDependencies = {},
): Promise<AskOutcome> {
  const { endUser, snapshot } = input;
  const now = dependencies.now ?? (() => new Date());
  const owner = {
    projectId: endUser.projectId,
    tenantKey: endUser.tenantKey,
    subject: endUser.subject,
  };
  const subjectHash = usageSubjectHash(owner.projectId, owner.tenantKey, owner.subject);
  // One request-log entry, as for a turn in the embed: the end user by pseudonym only.
  const log = startAssistantRequestLog(
    {
      projectId: owner.projectId,
      surface: "embedded-chat",
      actor: { kind: "end-user", credentialId: endUser.credentialId, subjectHash },
      tenantId: owner.tenantKey,
      threadId: null,
    },
    dependencies.assistantLog,
  );
  const refuse = async (
    status: number,
    code: string,
    outcome: Exclude<AskOutcome, { ok: true }>,
  ): Promise<AskOutcome> => {
    await log.reject(new Response(null, { status }), code);
    return outcome;
  };
  const unavailable = (code: string) =>
    refuse(EMBED_CHAT_UNAVAILABLE.status, code, {
      ok: false,
      refusal: "unavailable",
      message: EMBED_CHAT_UNAVAILABLE.message,
    });

  /** Work before the model runs: a failure there still ends the question's log entry. */
  const logged = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (cause) {
      log.trace.fail("start-failed");
      await log.finish({ status: 500 });
      throw cause;
    }
  };

  const readPermissionSet =
    dependencies.readPermissionSet ??
    (async (projectId: string, permissionSetId: string) =>
      (await import("@/lib/embed-access/store")).readEmbedPermissionSet(
        projectId,
        permissionSetId,
      ));
  const permissionSet = await logged(() =>
    readPermissionSet(owner.projectId, endUser.permissionSetId),
  );
  if (!permissionSet)
    return refuse(403, "HQ_CLOUD_ACCESS_PERMISSION_SET_MISSING", {
      ok: false,
      refusal: "forbidden",
      message: "This connection can no longer use the assistant.",
    });
  const client =
    dependencies.client === undefined
      ? (() => {
          const apiKey = serverEnvironment().anthropicApiKey;
          return apiKey ? new Anthropic({ apiKey }) : null;
        })()
      : dependencies.client;
  if (!client) return unavailable(EMBED_CHAT_UNAVAILABLE.code);

  const admitted = await logged(() =>
    admitEmbedMessage(owner, permissionSet.limits, now, dependencies),
  );
  if (!admitted.ok) {
    switch (admitted.refusal) {
      case "not-found":
        return refuse(404, "HQ_CLOUD_THREAD_NOT_FOUND", {
          ok: false,
          refusal: "not-found",
          message: "This project is no longer available.",
        });
      // Its log entry keeps the plan's code: Logs is the provider's, not the end user's.
      case "unavailable":
        return unavailable(admitted.code);
      case "usage-limit":
        return refuse(429, `HQ_CLOUD_EMBED_USAGE_LIMIT:${admitted.limit}`, admitted);
    }
  }
  const { organizationId, caps, metering } = admitted;
  const tenant = { projectId: owner.projectId, tenantKey: owner.tenantKey };
  const { customerContext, catalog } = await logged(async () => ({
    customerContext: await (
      dependencies.readCustomerContext ??
      (await import("@/lib/customer-context/store")).readCustomerContext
    )(tenant),
    catalog: embedChatCatalog(snapshot.deployment, endUser.principal, endUser.permission, {
      relationshipMeasures: await executorSupports("relationship-measures"),
    }),
  }));
  const allowed = new Set(Object.keys(endUser.permission));
  const runQuery =
    dependencies.runQuery ??
    (async (path: string, body: unknown) => {
      const { handleEndUserExecuteRequest } = await import("@/lib/gateway/execute-handler");
      const traceparent = input.request.headers.get("traceparent");
      return handleEndUserExecuteRequest(
        new Request(new URL(path, input.request.url), {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(traceparent ? { traceparent } : {}),
          },
          body: JSON.stringify(body),
        }),
        path.split("/").filter(Boolean),
        { target: input.target, readSnapshot: async () => snapshot },
        endUser,
      );
    });

  /** Each answer query's rows as the model was given them, by tool call. */
  const rows = new Map<string, readonly Record<string, unknown>[]>();
  const answers: AskAnswer[] = [];
  let text = "";
  let failure: string | null = null;
  let notice: string | null = null;
  const signal = AbortSignal.any([
    AbortSignal.timeout(TURN_DEADLINE_MS),
    ...(input.signal ? [input.signal] : []),
  ]);
  for await (const event of loggedTurn(
    runEmbedChatTurn({
      client,
      model: EMBED_CHAT_MODELS[permissionSet.modelTier],
      system: embedChatSystemPrompt(catalog, customerContext, "mcp"),
      // A question on its own: no thread, so no earlier turn's rows.
      history: [],
      text: input.question,
      runQuery: async (dataset, query) => {
        const endpoint = allowed.has(dataset)
          ? datasetEndpointPath(snapshot.deployment, dataset)
          : null;
        if (!endpoint)
          return {
            ok: false,
            status: 404,
            message: `There is no dataset named "${dataset}" in the catalog.`,
          };
        return queryOutcome(await runQuery(endpoint, query));
      },
      observeQuery: (observation) => {
        if (observation.answer && observation.outcome?.ok)
          rows.set(observation.toolUseId, observation.outcome.rows);
      },
      shapeOf: (dataset) => datasetShape(snapshot.deployment, dataset),
      queryFeatures: queryFeaturesFor(snapshot.deployment),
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
      signal,
    }),
    log,
  )) {
    switch (event.type) {
      case "text":
        text += event.delta;
        break;
      case "answer":
        answers.push({
          title: event.title,
          dataset: event.dataset,
          chart: event.chart,
          rowCount: event.rowCount,
          rows: rows.get(event.answerId) ?? [],
          ...(event.requestId ? { requestId: event.requestId } : {}),
        });
        break;
      case "notice":
        notice = event.message;
        break;
      case "error":
        failure = event.message;
        break;
    }
  }
  if (failure !== null && answers.length === 0)
    return { ok: false, refusal: "failed", message: failure };
  // Answers already drawn are kept, with why there is no more: without it the caller's
  // assistant would read a cut-off reply as the whole one.
  const stopped = failure ?? notice;
  return { ok: true, text: text.trim(), answers, ...(stopped ? { notice: stopped } : {}) };
}
