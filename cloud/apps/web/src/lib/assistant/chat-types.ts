import type { DraftDocument } from "@/lib/semantic-draft/documents/document-writes";
import { type OnboardingEntry } from "@/lib/semantic-draft/ledger/ledger";
import type { OnboardingResolution } from "@/lib/semantic-draft/issues/issues";
import { type SamplePolicy } from "@hypequery/onboard-engine/sample-policy";
import { type AskedQuestion } from "@/lib/chat/questions";
import type { BetaMessageParam } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import { type BusinessProfile } from "@/lib/semantic-draft/tools/tools";
import type { ThreadEntry } from "@/lib/assistant/threads";
import { type Answer } from "@/lib/analyses/run-query";
import type { AnalysisEvent } from "@/lib/analyses/tools";
import type { EmbedChatMode } from "@/lib/embed-chat/tool-handlers";
import type { DashboardChange } from "@/lib/dashboards/assistant";
import type { QueryFailure, TurnEndReason } from "@hypequery/embed/internal/protocol";
import type { SettledReading } from "@/lib/chat-record/resolver/index";
import type { Diagnosis } from "@/lib/chat-record/fix";
import type { FlaggedAnswer } from "./diagnose-tool";

export type { TurnEndReason };

/** The app's chats' default model; a deployment may pick another (`ANTHROPIC_ASSISTANT_MODEL`). */
export { DEFAULT_ASSISTANT_MODEL as SEMANTIC_DRAFT_MODEL } from "@/lib/assistant/limits";
export { AUTO_COMPACT_TOKENS, CONTEXT_WINDOW } from "@/lib/assistant/limits";

export type ChatEvent =
  /** The turn record of this turn: its id only; the trace pane fetches it. */
  | { readonly type: "record"; readonly id: string }
  /** The diagnosis of a flagged answer: the trace pane draws it and its fix. */
  | {
      readonly type: "diagnosis";
      readonly answerId: string;
      readonly recordId: string;
      readonly diagnosis: Diagnosis;
    }
  /** The thread this turn belongs to; a new Published chat learns its id here. */
  | { readonly type: "thread"; readonly id: string; readonly title: string }
  | { readonly type: "text"; readonly delta: string }
  /** What the assistant is doing while no text streams, e.g. "Thinking". */
  | { readonly type: "activity"; readonly label: string }
  | {
      readonly type: "draft";
      readonly contract: ProtocolDeploymentContractAnyVersion;
      readonly revision: number;
    }
  | {
      readonly type: "profile";
      readonly profile: BusinessProfile;
      readonly revision: number;
      /** Which documents the edit wrote, so the turn can say so. */
      readonly documents: readonly DraftDocument[];
    }
  /** Approval on: the proposal so far, which the draft does not have yet. */
  | { readonly type: "staged"; readonly contract: ProtocolDeploymentContractAnyVersion }
  /** One finished tool call, for the turn's progress list. */
  /** `answerId`: the answer card this step made, so the step can show how it was calculated. */
  /** `failure`: why a query failed, as the gateway said. */
  | {
      readonly type: "step";
      readonly label: string;
      readonly ok: boolean;
      readonly answerId?: string;
      readonly failure?: QueryFailure;
    }
  /** Tokens the conversation holds in context after the latest request. */
  | { readonly type: "usage"; readonly contextTokens: number }
  /** Published chat: a change to make in a draft, offered to the member. */
  | { readonly type: "proposal"; readonly request: string }
  /** Questions the member answers one at a time; their answers are the next message. */
  | { readonly type: "questions"; readonly questions: readonly AskedQuestion[] }
  /**
   * An answer card, whose numbers come from running its query. The embedded
   * chat also reports how many rows it returned.
   */
  | { readonly type: "answer"; readonly answer: Answer; readonly rowCount?: number }
  /** Embedded chat: the assistant created or changed one of the end user's analyses. */
  | AnalysisEvent
  /** Published chat: the assistant created or changed a dashboard. */
  | { readonly type: "dashboard"; readonly change: DashboardChange }
  /** The member's confirmation of these measures was recorded (confirm_measures). */
  | { readonly type: "confirmed"; readonly measures: readonly string[] }
  /** Older turns were summarized before this turn. */
  | { readonly type: "compacted"; readonly contextTokens: number }
  /** Informational; the turn still completes with `done`. */
  | { readonly type: "notice"; readonly message: string }
  /** run_query couldn't reach the query service; the chat shows it once, as a banner. */
  | { readonly type: "queries-unavailable" }
  | { readonly type: "error"; readonly message: string }
  /** The stored turn, as the member will see it from now on. */
  | { readonly type: "done"; readonly entry: ThreadEntry }
  /**
   * The last event of every turn, exactly once: `done` (stored), `error` (an
   * error event said why), `stopped` (Stop), or `timeout` (its deadline).
   */
  | { readonly type: "end"; readonly reason: TurnEndReason };

/** What the runner yields: the client's events, then the model's new turns to store. */
export type RunnerEvent =
  | Exclude<ChatEvent, { type: "done" }>
  /** After each whole tool round: the turn's messages so far, to store as it runs. */
  | { readonly type: "checkpoint"; readonly messages: BetaMessageParam[] }
  | { readonly type: "done"; readonly messages: BetaMessageParam[] };

/**
 * Where a chat runs: in a draft it edits, on Published, which it only reads,
 * or embedded in a customer's product for their end users.
 */
export type ChatMode =
  | {
      readonly kind: "draft";
      readonly draftId: string;
      readonly schema: DiscoveredSchema;
      readonly onboardingResolutions?: readonly OnboardingResolution[];
      readonly samplePolicy?: SamplePolicy;
      /** Server-authorized structured observations, never raw history or SQL shapes. */
      readonly queryHistoryContext?: unknown;
      /** Server-derived: before a first publication, use the evidence-led setup policy. */
      readonly conversation?: "setup" | "draft";
      /** `ask` stages edits as a proposal the member approves; `auto` writes the draft. */
      readonly approval: "ask" | "auto";
      /**
       * What the turn edits: the working copy with earlier pending proposals
       * on top in `ask` mode (the proposal starts here), the working copy in
       * `auto`. Tools re-read the draft in `auto`, so edits made meanwhile stay.
       */
      readonly base: ProtocolDeploymentContractAnyVersion;
      /**
       * The draft's saved staging release, when there is one: `run_query` checks
       * numbers on it, as the member. Unsaved edits aren't in it yet.
       */
      readonly staging?: ProtocolDeploymentContractAnyVersion;
      /** The member holds `data:all-customers`: tenant-scoped datasets are queryable (0022). */
      readonly allCustomers?: boolean;
    }
  | {
      readonly kind: "published";
      readonly contract: ProtocolDeploymentContractAnyVersion | null;
      readonly businessProfile: BusinessProfile;
      readonly ledger?: readonly OnboardingEntry[];
      /** The live release, which keys the resolver's term index. */
      readonly releaseIdentity?: string;
      /** Readings people settled: shipped corrections and Editors' confirmations. */
      readonly settled?: readonly SettledReading[];
      /** A step of an earlier answer the member flagged: this turn diagnoses it. */
      readonly flag?: FlaggedAnswer;
      /** The member's dashboard open beside the chat: a change applies to it by default. */
      readonly dashboard?: { readonly id: string; readonly title: string };
      /**
       * How a change to the model is taken forward: `draft` offers one
       * (propose_draft), the default; `request` asks the team for it
       * (request_metric), for members who can't edit the model (Analysts).
       */
      readonly modelChanges?: "draft" | "request";
      /** The member holds `data:all-customers`: tenant-scoped datasets are queryable (0022). */
      readonly allCustomers?: boolean;
    }
  | EmbedChatMode;
