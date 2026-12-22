import type { z } from "zod";
import { redactCredentials } from "@/lib/privacy/redact-credentials";
import { ledgerContext } from "@/lib/semantic-draft/ledger/ledger";
import { onboardingDecisionContext, onboardingIssues } from "@/lib/semantic-draft/issues/issues";
import { numberFindings } from "@/lib/semantic-draft/evidence/number-findings";
import { DEFAULT_SAMPLE_POLICY, withheldBy } from "@hypequery/onboard-engine/sample-policy";
import { staticGates } from "@/lib/semantic-draft/checks/gates";
import { askUserInputSchema } from "@/lib/chat/questions";
import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import {
  SemanticDraftReadOnlyError,
  SemanticDraftNotFoundError,
} from "@/lib/semantic-draft/draft/draft-errors";
import { applyTool } from "@/lib/semantic-draft/tools/tools";
import { publicationHolds } from "@/lib/semantic-draft/eligibility/publication-holds";
import { profileDocuments } from "@/lib/semantic-draft/documents/document-writes";
import {
  datasetShape,
  runQueryTool,
  type Interpretation,
  type QueryObserver,
  type RunQuery,
} from "@/lib/analyses/run-query";
import { queryFeaturesFor } from "@/lib/analyses/query-features";
import { memberQueryableDatasets } from "@/lib/analyses/member-query";
import { diffContracts } from "@/lib/semantic-draft/review/diff";
import { openAnalysisInput, runAnalysisTool } from "@/lib/analyses/tools";
import { jsonForModel } from "@/lib/chat/model-text";
import type { dashboardToolCallbacks } from "@/lib/dashboards/assistant";
import type { ChatMode, RunnerEvent } from "./chat-types";
import type { JoinQuery } from "@hypequery/onboard-engine/join-candidate-runner";
import {
  checkJoin,
  fillRecentPartitions,
  type JoinCheck,
} from "@hypequery/onboard-engine/join-check";
import {
  checkJoinInput,
  joinCheckForModel,
  joinCheckRequest,
} from "@/lib/semantic-draft/tools/check-join-tool";
import { confirmMeasuresInput } from "@/lib/semantic-draft/tools/confirm-measures-tool";
import type { ToolOutcome as ChatToolOutcome, ToolUse } from "@/lib/chat/tools";
import type { RecordEventKind } from "@/lib/chat-record/model";
import { checkInterpretation } from "./resolve-tool";

export type ToolOutcome = ChatToolOutcome<RunnerEvent>;
export type { ToolUse };
export type ToolContext = {
  /** The app's chats: whose project and member. The embedded chat has neither. */
  readonly projectId?: string;
  readonly userId?: string;
  /** The chat this turn runs in, e.g. for the metric request it asks. */
  readonly threadId?: string;
  readonly runQuery?: RunQuery;
  /** The turn record's observer of every run_query call. */
  readonly observeQuery?: QueryObserver;
  /** Appends an event to the turn record, e.g. the resolver's reading. */
  readonly recordEvent?: (kind: RecordEventKind, body: Record<string, unknown>) => void;
  readonly readProduction?: () => Promise<ProtocolDeploymentContractAnyVersion | null>;
  /** Production: the project's dashboards, as the member. */
  readonly dashboards?: ReturnType<typeof dashboardToolCallbacks>;
  /** A draft: bounded join probes on the project's ClickHouse, for check_join. */
  readonly joinQuery?: () => Promise<JoinQuery>;
  /**
   * The member's own message this turn, as they sent it: never model output,
   * tool results or data. Tools that act on the member's say-so check it.
   */
  readonly memberMessage?: string;
};
/** How one tool runs; `tools.ts` says which chats offer it. */
export type ToolHandler = (
  use: ToolUse,
  mode: ChatMode,
  context: ToolContext,
  stage: Stage,
) => Promise<ToolOutcome>;

/** The proposal being built in `ask` mode, carried across one turn's tool calls. */
export type Stage = {
  contract: ProtocolDeploymentContractAnyVersion | null;
  /** The query service was unreachable earlier this turn: don't call it again. */
  queriesDown?: boolean;
  /** check_join results this turn: upsert_relationship's evidence. */
  joinChecks?: JoinCheck[];
  /** Candidate ids resolve_question offered this turn, which run_query's interpretation cites. */
  resolved?: Set<string>;
  /** The latest value of each dataset's time fields this turn, keyed `dataset\nfield`. */
  latest?: Map<string, Promise<string | undefined>>;
};

/**
 * The latest value of a time field, read as the member reads the dataset (their
 * tenant and permissions): one row, newest first, once per field per turn.
 */
function latestReader(runQuery: NonNullable<ToolContext["runQuery"]>, stage: Stage) {
  return (dataset: string, field: string) => {
    const key = `${dataset}\n${field}`;
    const cache = (stage.latest ??= new Map());
    if (!cache.has(key))
      cache.set(
        key,
        runQuery(dataset, {
          dimensions: [field],
          orderBy: [{ field, direction: "desc" }],
          limit: 1,
        }).then((outcome) => {
          const value = outcome.ok ? outcome.rows[0]?.[field] : undefined;
          return typeof value === "string" && value ? value : undefined;
        }),
      );
    return cache.get(key)!;
  };
}

const QUERIES_DOWN =
  "The query service is unavailable right now, so no query can run. Don't call run_query again in this turn. The user already sees a banner saying so: don't explain the outage or apologise; at most say the number can be checked once it's back, and carry on with anything that doesn't need a query.";

/** Memory and draft tools are the app's, where a member is always signed in. */
function memberOf(context: ToolContext) {
  if (!context.projectId || !context.userId)
    throw new Error("This tool runs only in hypequery's chats.");
  return { projectId: context.projectId, userId: context.userId };
}

/** A refusal the model reads: the tool did nothing. */
const refuse = (content: string, events: RunnerEvent[] = []): ToolOutcome => ({
  content,
  isError: true,
  events,
});

/** The tool's input, or the refusal naming its first problem after `prefix`. */
function parsed<T>(
  schema: z.ZodType<T>,
  input: unknown,
  prefix: string,
): { data: T } | { refusal: ToolOutcome } {
  const result = schema.safeParse(input);
  return result.success
    ? { data: result.data }
    : { refusal: refuse(`${prefix}: ${result.error.issues[0]?.message ?? "check the schema"}.`) };
}

type DraftMode = Extract<ChatMode, { kind: "draft" }>;

/** The member's draft, re-read per call; a writable read refuses an archived one. */
async function readDraftFor(
  context: ToolContext,
  mode: DraftMode,
  options: { readonly writable: boolean },
) {
  const member = memberOf(context);
  const { readDraft } = await import("@/lib/semantic-draft/draft/store");
  const draft = await readDraft(member.projectId, mode.draftId);
  if (!draft) throw new SemanticDraftNotFoundError();
  if (options.writable && draft.archived) throw new SemanticDraftReadOnlyError();
  return { ...member, draft };
}

/** What draft edits apply to: the staged proposal when changes need approval, else the draft. */
const workingContract = (
  mode: DraftMode,
  stage: Stage,
  draft: { readonly contract: ProtocolDeploymentContractAnyVersion },
) => (mode.approval === "ask" ? (stage.contract ?? mode.base) : draft.contract);

const STAGED_NOTE =
  ' {"staged": true, "note": "Proposed to the user for approval; not in the draft until they apply it."}';

/** The analysis tools on Production: read and change the project's dashboards. */
export const runDashboardTool: ToolHandler = async (use, _mode, context) => {
  if (!context.dashboards) return refuse("Dashboards can't be changed in this chat.");
  const outcome = await runAnalysisTool(use.name, use.input, context.dashboards.callbacks);
  return {
    content: outcome.content,
    isError: outcome.isError,
    events: context.dashboards.drain().map((change) => ({ type: "dashboard", change })),
  };
};

/**
 * open_analysis: opens one of the member's dashboards beside the chat,
 * through the same dashboard event a create or update sends, at its current
 * revision. Read with get_analysis's access (only the member's own); it
 * changes nothing, and one already open beside the chat is left as it is.
 */
export const runOpenDashboard: ToolHandler = async (use, mode, context) => {
  if (!context.dashboards) return refuse("Dashboards can't be opened in this chat.");
  const input = openAnalysisInput.safeParse(use.input);
  const found = input.success
    ? await context.dashboards.callbacks.get(input.data.analysisId)
    : null;
  if (!found) return refuse("There is no dashboard with that id. Use list_analyses.");
  const title = found.document.title;
  if (mode.kind === "published" && mode.dashboard?.id === found.id)
    return {
      content: jsonForModel({ opened: false, note: "It is already open beside the chat." }),
      isError: false,
      events: [],
    };
  return {
    content: jsonForModel({ opened: true, analysisId: found.id, title }),
    isError: false,
    events: [
      {
        type: "dashboard",
        change: {
          action: "opened",
          dashboardId: found.id,
          title,
          revision: found.revision,
          summary: [],
        },
      },
    ],
  };
};

/** ask_user: questions the member answers one at a time, in every chat. */
export const runAskUser: ToolHandler = async (use) => {
  const input = parsed(askUserInputSchema, use.input, "Invalid questions");
  if ("refusal" in input) return input.refusal;
  // Related questions arrive together (B2): the stepper shows one at a time, then a review.
  return {
    content:
      "The user now sees these questions one at a time. Stop here; their answers arrive as their next message.",
    isError: false,
    events: [{ type: "questions", questions: input.data.questions }],
  };
};

/** Queries run on Production in a published chat, on the staging release in a draft. */
export const queriedContract = (mode: ChatMode) =>
  mode.kind === "published" ? mode.contract : mode.kind === "draft" ? (mode.staging ?? null) : null;

/** run_query: an answer card whose numbers come from running its query. */
export const runQuery: ToolHandler = async (use, mode, context, stage) => {
  const toolInput = use.input;
  const queried = queriedContract(mode);
  if (!context.runQuery || !queried) return refuse("Queries can't run in this chat yet.");
  if (stage.queriesDown) return refuse(QUERIES_DOWN);
  const { answer, content, isError, unavailable, failure } = await runQueryTool(
    use.id,
    toolInput,
    context.runQuery,
    (dataset) => datasetShape(queried, dataset),
    queryFeaturesFor(queried),
    context.observeQuery &&
      ((observation) =>
        context.observeQuery!({
          ...observation,
          interpretationCheck: checkInterpretation(
            observation.interpretation as Interpretation | undefined,
            stage.resolved,
          ),
        })),
    latestReader(context.runQuery, stage),
  );
  // The failed query's step says why, as the gateway did.
  const why = failure ? { failure } : {};
  // Retrying a service that's down only makes the member wait: say so once.
  if (unavailable) {
    stage.queriesDown = true;
    return { ...refuse(QUERIES_DOWN, [{ type: "queries-unavailable" }]), ...why };
  }
  return {
    content,
    isError,
    ...why,
    events: answer
      ? [
          {
            type: "answer",
            answer: {
              answerId: answer.answerId,
              title: answer.title,
              dataset: answer.dataset,
              query: answer.query,
              chart: answer.chart,
              ...(answer.requestId ? { requestId: answer.requestId } : {}),
            },
          },
        ]
      : [],
  };
};

/** get_model: the published model and the business profile. */
export const getModel: ToolHandler = async (_use, mode) => {
  if (mode.kind !== "published") return refuse("Not available here.");
  return {
    content: JSON.stringify({
      contract: mode.contract,
      queryable: mode.contract
        ? memberQueryableDatasets(mode.contract, Boolean(mode.allCustomers))
        : [],
      businessProfile: mode.businessProfile,
      onboarding: ledgerContext(mode.ledger ?? [], mode.contract),
    }),
    isError: false,
    events: [],
  };
};

/** propose_draft: offers to make a change in a draft; Production stays locked. */
export const proposeDraft: ToolHandler = async (use) => {
  const toolInput = use.input;
  const request = (toolInput as { request?: unknown } | null)?.request;
  if (typeof request === "string" && request.trim())
    return {
      content:
        "The user now sees an offer to start a draft with this change, or add it to one of their drafts. Stop here and wait for them.",
      isError: false,
      events: [{ type: "proposal", request: request.trim() }],
    };
  return refuse("Describe the change to make in a draft.");
};

/**
 * request_metric: an Analyst asks the team for a metric Production doesn't
 * have. It is recorded for the members who edit the model, who see it in
 * their Production chat and can start a draft from it.
 */
export const requestMetric: ToolHandler = async (use, mode, context) => {
  const request = (use.input as { request?: unknown } | null)?.request;
  if (typeof request !== "string" || !request.trim())
    return refuse("Describe the metric to ask for.");
  if (mode.kind !== "published" || !context.projectId || !context.userId)
    return refuse("Not available here.");
  const { recordMetricRequest } = await import("@/lib/assistant/metric-requests");
  try {
    await recordMetricRequest({
      projectId: context.projectId,
      userId: context.userId,
      request: request.trim(),
      ...(context.threadId ? { threadId: context.threadId } : {}),
    });
  } catch (error) {
    return refuse(error instanceof Error ? error.message : "The request couldn't be recorded.");
  }
  return {
    content:
      "Recorded: the team who maintains the data model sees this request. Tell the user in one sentence that you've asked them, and don't promise when it will be added.",
    isError: false,
    events: [],
  };
};

/** A draft tool: read the draft, apply the edit, then save it or stage it for approval. */
export const runDraftTool: ToolHandler = async (use, mode, context, stage) => {
  const { name, input: toolInput } = use;
  if (mode.kind !== "draft") return refuse("Not available here.");
  const { saveBusinessProfile, saveDraftContract } =
    await import("@/lib/semantic-draft/draft/store");
  const { readDraftLedger } = await import("@/lib/semantic-draft/evidence/ledger-store");
  // Re-read per call so review-pane edits made meanwhile are not overwritten.
  const { projectId, userId, draft } = await readDraftFor(context, mode, { writable: false });
  if (name === "diff_production") {
    if (!context.readProduction) return refuse("Production can't be read in this chat.");
    const production = await context.readProduction();
    const diff = diffContracts(production ?? { ...draft.contract, datasets: [] }, draft.contract);
    return {
      content: JSON.stringify({
        production: production ? "live" : "nothing published yet",
        summary: diff.summary,
        changes: diff.changes.map((change) => ({
          change: change.change,
          item: change.item,
          dataset: change.dataset,
          name: change.name,
          ...(change.fields.length
            ? { properties: change.fields.map((field) => field.field) }
            : {}),
          ...(change.breaking ? { breaking: change.reasons } : {}),
        })),
      }),
      isError: false,
      events: [],
    };
  }
  if (draft.archived) throw new SemanticDraftReadOnlyError();
  const staging = mode.approval === "ask";
  const outcome = applyTool(
    name,
    toolInput,
    workingContract(mode, stage, draft),
    mode.schema,
    draft.businessProfile,
    { joinChecks: stage.joinChecks ?? [] },
  );
  const events: RunnerEvent[] = [];
  let revision = draft.revision;
  if (outcome.profile) {
    await saveBusinessProfile(projectId, outcome.profile, userId, mode.draftId, revision);
    events.push({
      type: "profile",
      profile: outcome.profile,
      revision: ++revision,
      documents: profileDocuments(draft.businessProfile, outcome.profile),
    });
  }
  if (outcome.changed && staging) {
    stage.contract = outcome.contract;
    events.push({ type: "staged", contract: outcome.contract });
    return { content: outcome.content + STAGED_NOTE, isError: false, events };
  }
  if (outcome.changed) {
    await saveDraftContract(projectId, outcome.contract, userId, mode.draftId, revision);
    events.push({ type: "draft", contract: outcome.contract, revision: ++revision });
  }
  return {
    content:
      name === "get_draft" || name === "check_gates"
        ? JSON.stringify({
            ...JSON.parse(outcome.content),
            gates: staticGates(outcome.contract, mode.schema, draft.onboardingResolutions ?? []),
            onboardingResolutions: onboardingDecisionContext(draft.onboardingResolutions ?? []),
            // Findings that change a number, each with the question to ask (names and counts only).
            numberFindings: numberFindings(
              mode.schema,
              outcome.contract,
              outcome.profile ?? draft.businessProfile,
              onboardingIssues(mode.schema, outcome.contract, draft.onboardingResolutions ?? []),
              // The provider sees no value the sample policy withholds.
              withheldBy(mode.schema, mode.samplePolicy ?? DEFAULT_SAMPLE_POLICY),
            ),
            // Of the saved draft: unverified measures, and whether they hold publishing back
            // (only before the first publish).
            publicationHolds: publicationHolds(
              draft,
              await readDraftLedger(projectId, mode.draftId),
              context.readProduction ? Boolean(await context.readProduction()) : false,
            ),
          })
        : outcome.content,
    isError: Boolean(outcome.isError),
    events,
  };
};

/**
 * check_join: one bounded probe of a key pair on the project's ClickHouse.
 * The result is the evidence upsert_relationship needs this turn; the model
 * sees counts and names only.
 */
export const runCheckJoin: ToolHandler = async (use, mode, context, stage) => {
  if (mode.kind !== "draft") return refuse("Not available here.");
  const input = parsed(checkJoinInput, use.input, "Invalid input");
  if ("refusal" in input) return input.refusal;
  if (!context.joinQuery) return refuse("Joins can't be checked in this chat.");
  const { draft } = await readDraftFor(context, mode, { writable: false });
  const request = joinCheckRequest(input.data, workingContract(mode, stage, draft), mode.schema);
  if (typeof request === "string") return refuse(request);
  let query: JoinQuery;
  try {
    query = await context.joinQuery();
  } catch (error) {
    const why =
      error instanceof Error ? redactCredentials(error.message) : "ClickHouse can't be reached.";
    return refuse(
      `The join couldn't be checked: ${why} Don't add or refuse it on a guess; say it will be checked once the connection works.`,
    );
  }
  // A schema saved before discovery recorded each table's sample partition gets it now.
  const { schema } = await fillRecentPartitions(mode.schema, [request.child.table], query);
  const measured = await checkJoin(schema, request, query);
  // A skipped check carries ClickHouse's error, which reaches the model.
  const check: JoinCheck =
    measured.status === "skipped"
      ? { ...measured, reason: redactCredentials(measured.reason) }
      : measured;
  (stage.joinChecks ??= []).push(check);
  return {
    content: JSON.stringify(joinCheckForModel(check, mode.schema, mode.samplePolicy)),
    isError: false,
    events: [],
  };
};

/**
 * What the member's own message must say before the assistant may confirm
 * measures for them. Instructions injected into data or tool results never
 * reach this text, so they can't open it.
 */
export const ASKED_TO_CONFIRM =
  /\b(?:accept(?:ed|ing)?|confirm(?:ed|ing)?|approve[ds]?|sign(?:ed)?[- ]off|look(?:s)? (?:right|good|fine|ok))\b/i;

/**
 * confirm_measures: the member asked in the chat to accept measures. Recorded as
 * their confirmation, with the review buttons' rules; the chat reloads the draft.
 */
export const runConfirmMeasures: ToolHandler = async (use, mode, context) => {
  if (mode.kind !== "draft") return refuse("Not available here.");
  if (!ASKED_TO_CONFIRM.test(context.memberMessage ?? ""))
    return refuse(
      "Not recorded: the user's latest message doesn't ask to accept or confirm measures. Only the user can; ask them, or point them to the review card.",
    );
  const input = parsed(confirmMeasuresInput, use.input, "Invalid input");
  if ("refusal" in input) return input.refusal;
  const { userId, draft } = await readDraftFor(context, mode, { writable: true });
  const measures = input.data.all
    ? draft.contract.datasets.flatMap((dataset) =>
        dataset.measures.map((measure) => ({ dataset: dataset.name, measure: measure.name })),
      )
    : input.data.measures;
  if (!measures.length) return refuse("Name the measures to confirm, or set all.");
  const { confirmDraftMeasures } = await import("@/lib/semantic-draft/publish/confirm-measures");
  const outcome = await confirmDraftMeasures({ draft, userId, measures });
  const named = (item: { dataset: string; measure: string }) => `${item.dataset}.${item.measure}`;
  return {
    content: JSON.stringify({
      confirmed: outcome.confirmed.map(named),
      notConfirmed: outcome.refused.map((item) => ({ measure: named(item), why: item.reason })),
      note: "Recorded as the user's confirmation; their review card updates. Report both lists briefly.",
    }),
    isError: false,
    events: outcome.confirmed.length
      ? [{ type: "confirmed", measures: outcome.confirmed.map(named) }]
      : [],
  };
};
