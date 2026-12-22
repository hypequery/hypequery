import {
  glossaryChanged,
  type DraftDocument,
} from "@/lib/semantic-draft/documents/document-writes";
import type { AskedQuestion } from "@/lib/chat/questions";
import type Anthropic from "@anthropic-ai/sdk";
import type { Answer, RunQuery } from "@/lib/analyses/run-query";
import type { BetaMessageParam } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import {
  AUTO_COMPACT_TOKENS,
  compactTranscript,
  runSemanticDraftChat,
  type ChatEvent,
  type ChatMode,
} from "@/lib/assistant/chat";
import { textOf, withUserText } from "@/lib/chat/transcript";
import { superviseTurn, type TurnControl } from "@/lib/chat/turn-run";
import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import type { DashboardChange, dashboardToolCallbacks } from "@/lib/dashboards/assistant";
import type { JoinQuery } from "@hypequery/onboard-engine/join-candidate-runner";
import { decisionNote, pruneChangeSets, turnChanges } from "./changes";
import type { AssistantTurnTrace } from "@/lib/request-logs/assistant-trace";
import type { TurnRecorder } from "@/lib/chat-record/recorder";
import { historyWindow, modeContext, turnIndexOf } from "./record-context";
import {
  checkpointTurn,
  ClaimLostError,
  finishTurn,
  holdsClaim,
  releaseTurn,
  saveCompaction,
  type AssistantThread,
  type ThreadEntry,
  type ThreadOwner,
  type ThreadTurn,
  type TurnStep,
} from "./threads";

/**
 * One turn of a stored chat, on a thread the caller has claimed: summarizes
 * older turns first when the context is past AUTO_COMPACT_TOKENS, runs the
 * model, and stores the turn as it goes: `in-progress` from the start, after
 * every tool round, then finished. A turn that fails is stored `failed` with
 * what it did; Stop (another request) marks it `stopped` and releases the
 * claim, which this run notices and ends. The turn never depends on the
 * member's connection: callers run it to the end whether or not anyone listens.
 * Its last event is `end`, exactly once, with how it ended as stored: `done`,
 * `error`, `stopped` (by Stop) or `timeout` (by `signal`, its deadline).
 */
export function runThreadTurn(input: {
  readonly client: Pick<Anthropic, "beta">;
  readonly owner: ThreadOwner;
  readonly thread: AssistantThread;
  readonly mode: ChatMode;
  readonly organizationId: string;
  readonly text: string;
  /** What the member sees instead of the request, e.g. for Fix with AI. */
  readonly displayText?: string;
  /** Datasets the member @mentioned. */
  readonly mentions?: readonly string[];
  /** The claim the caller took; every write is made under it. */
  readonly claim: Date;
  /** Production: runs `run_query` as the member. */
  readonly runQuery?: RunQuery;
  /** Drafts: what is live, for comparing the draft with Production. */
  readonly readProduction?: () => Promise<ProtocolDeploymentContractAnyVersion | null>;
  /** Production: the project's dashboards, as the member. */
  readonly dashboards?: ReturnType<typeof dashboardToolCallbacks>;
  /** Drafts: bounded join probes for `check_join`. */
  readonly joinQuery?: () => Promise<JoinQuery>;
  /** The deployment's assistant model, for the turn and any compaction before it. */
  readonly model?: string;
  /** The turn's request-log entry: metadata only. */
  readonly trace?: AssistantTurnTrace;
  /**
   * The turn record, with the route's part of its context. The turn
   * places it in the thread, writes it at each checkpoint and ends it; a
   * write that fails is logged and never fails the turn.
   */
  readonly recorder?: TurnRecorder;
  /** A deadline, e.g. before the platform ends the request; the turn is stored as failed. */
  readonly signal?: AbortSignal;
}): AsyncGenerator<ChatEvent> {
  const { owner, thread, recorder } = input;
  /** What to store if the turn ends early: the transcript and view up to the last checkpoint. */
  let partial: { messages: BetaMessageParam[]; entries: ThreadEntry[] } | null = null;
  let contextTokens = thread.contextTokens;
  let failure: string | undefined;
  // What goes wrong outside the model's loop (the loop says its own failures) is re-thrown
  // after `end`.
  return superviseTurn({
    holdsClaim: () => holdsClaim(owner, thread.id, input.claim),
    ...(input.signal ? { deadline: input.signal } : {}),
    run: turn,
    endEarly,
  });

  async function* turn({ signal, finish }: TurnControl): AsyncGenerator<ChatEvent> {
    let history: BetaMessageParam[] = thread.messages;
    let entries: ThreadEntry[] = [...thread.entries];
    const mentions = input.mentions?.length ? input.mentions : undefined;
    const steps: TurnStep[] = [];
    let proposal: string | undefined;
    let questions: readonly AskedQuestion[] | undefined;
    const answers: Answer[] = [];
    const dashboards: DashboardChange[] = [];
    let changed: ProtocolDeploymentContractAnyVersion | undefined;
    const written = new Set<DraftDocument>();

    /** The member's view of this turn from the model's messages so far. */
    const turnOf = (messages: readonly BetaMessageParam[], status?: ThreadTurn["status"]) => {
      // Listed in the order the documents appear, whatever order they were written.
      const documents = (["business", "glossary"] as const).filter((name) => written.has(name));
      return {
        kind: "turn",
        user: input.displayText ?? input.text,
        replies: messages.flatMap((message) =>
          message.role === "assistant" && textOf(message) ? [textOf(message)] : [],
        ),
        steps: [...steps],
        ...(proposal ? { proposal } : {}),
        ...(questions ? { questions } : {}),
        ...(answers.length ? { answers: placeAnswers(messages, answers) } : {}),
        ...(mentions ? { mentions } : {}),
        ...(dashboards.length ? { dashboards } : {}),
        ...(documents.length ? { documents } : {}),
        ...(changed && input.mode.kind === "draft"
          ? { changes: turnChanges(input.mode.base, changed, input.mode.approval) }
          : {}),
        ...(status ? { status } : {}),
        ...(recorder ? { recordId: recorder.id } : {}),
        at: new Date().toISOString(),
      } satisfies ThreadTurn;
    };
    /** The member's view with this turn last, in progress: what a reload shows and Stop finds. */
    const inProgress = (messages: readonly BetaMessageParam[] = []) =>
      pruneChangeSets([...entries, turnOf(messages, "in-progress")]);
    // The chat's id goes out once the turn is stored in progress: Stop needs both, and a new
    // chat's Stop waits for the id. Stop finds no turn before then (`stopTurn`).
    const threadEvent = { type: "thread", id: thread.id, title: thread.title } as const;
    let announced = false;
    let compactedNow = false;
    // Its index among the thread's turns, before this one is added.
    const turnIndex = turnIndexOf(thread.entries);

    if (contextTokens >= AUTO_COMPACT_TOKENS && history.length) {
      // Summarizing takes a while: the member's message is shown (and stoppable) meanwhile. The
      // transcript gains it once the model is asked, below.
      partial = { messages: history, entries: inProgress() };
      await checkpointTurn(owner, thread.id, partial, input.claim);
      yield threadEvent;
      announced = true;
      yield { type: "activity", label: "Summarizing earlier messages" };
      try {
        const compacted = await compactTranscript({
          client: input.client,
          mode: input.mode,
          messages: history,
          organizationId: input.organizationId,
          projectId: owner.projectId,
          ...(input.model ? { model: input.model } : {}),
          signal,
        });
        const marker = { kind: "compaction", auto: true, at: new Date().toISOString() } as const;
        entries = [...entries, marker];
        // The marker goes before this turn, which stays last and in progress.
        await saveCompaction(
          owner,
          thread.id,
          { ...compacted, entry: marker, entries: inProgress() },
          input.claim,
        );
        history = compacted.messages;
        contextTokens = compacted.contextTokens;
        compactedNow = true;
        partial = { messages: history, entries: inProgress() };
        yield { type: "compacted", contextTokens };
      } catch (error) {
        // The turn still fits the window; it runs on the full transcript.
        if (signal.aborted) throw error;
        console.error("Automatic chat compaction failed.", error);
      }
    }

    // The model hears what the member decided on its proposals, and which datasets they meant.
    const decided = decisionNote(entries);
    entries = decided.entries;
    const text = [
      decided.note,
      input.text,
      mentions ? `(Datasets I mean: ${mentions.map((name) => `@${name}`).join(", ")})` : null,
    ]
      .filter(Boolean)
      .join("\n\n");
    const next = withUserText(history, text);
    const checkpoint = async (messages: readonly BetaMessageParam[]) => {
      partial = { messages: [...next, ...messages], entries: inProgress(messages) };
      await checkpointTurn(owner, thread.id, partial, input.claim);
    };
    // The member's message is stored before the model runs, so a reload shows the turn.
    await checkpoint([]);
    if (!announced) yield threadEvent;
    if (recorder) {
      recorder.begin(
        { threadId: thread.id, turnIndex },
        {
          question: input.text,
          ...(input.displayText ? { displayText: input.displayText } : {}),
          ...(mentions ? { mentions } : {}),
          history: historyWindow({
            messages: history,
            entries,
            contextTokens,
            compactions: thread.compactions + (compactedNow ? 1 : 0),
            compactedNow,
          }),
          ...modeContext(input.mode),
        },
      );
      // The client fetches the record when it needs it; the stream carries only its id.
      yield { type: "record", id: recorder.id };
    }

    for await (const event of runSemanticDraftChat({
      client: input.client,
      messages: next,
      mode: input.mode,
      projectId: owner.projectId,
      organizationId: input.organizationId,
      userId: owner.userId,
      threadId: thread.id,
      ...(input.runQuery ? { runQuery: input.runQuery } : {}),
      ...(input.readProduction ? { readProduction: input.readProduction } : {}),
      ...(input.dashboards ? { dashboards: input.dashboards } : {}),
      ...(input.joinQuery ? { joinQuery: input.joinQuery } : {}),
      // Only what the member typed: the decision note and mentions are added by the app.
      memberMessage: input.text,
      ...(input.model ? { model: input.model } : {}),
      ...(input.trace ? { trace: input.trace } : {}),
      ...(recorder ? { recorder } : {}),
      signal,
    })) {
      if (event.type === "step")
        steps.push({
          label: event.label,
          ok: event.ok,
          ...(event.answerId ? { answerId: event.answerId } : {}),
          // Stored with the turn, so a reload says why a query failed.
          ...(event.failure ? { failure: event.failure } : {}),
        });
      else if (event.type === "proposal") proposal = event.request;
      else if (event.type === "questions") questions = event.questions;
      else if (event.type === "answer") answers.push(event.answer);
      // Opening one changed nothing: the turn keeps only changes, for their cards and Undo.
      else if (event.type === "dashboard") {
        if (event.change.action !== "opened") dashboards.push(event.change);
      } else if (event.type === "usage") contextTokens = event.contextTokens;
      else if (event.type === "draft" || event.type === "staged") changed = event.contract;
      else if (event.type === "profile") for (const name of event.documents) written.add(name);
      else if (event.type === "error") failure = event.message;
      // The loop's own end; the turn says its end below, once it is stored.
      if (event.type === "end") continue;
      if (event.type === "checkpoint") {
        await checkpoint(event.messages);
        // Written beside the checkpoint, never awaited: a slow write doesn't slow the turn.
        void recorder?.flush();
        continue;
      }
      if (event.type !== "done") {
        yield event;
        continue;
      }
      // A proposal waiting for approval hasn't reached the glossary yet.
      if (
        changed &&
        input.mode.kind === "draft" &&
        input.mode.approval === "auto" &&
        glossaryChanged(input.mode.base, changed)
      )
        written.add("glossary");
      const entry: ThreadTurn = turnOf(event.messages);
      await finishTurn(
        owner,
        thread.id,
        {
          messages: [...next, ...event.messages],
          entries: pruneChangeSets([...entries, entry]),
          contextTokens,
        },
        input.claim,
      );
      finish();
      await recorder?.end({
        replyText: entry.replies.join("\n\n"),
        answers: (entry.answers ?? []).map((answer) => ({
          answerId: answer.answerId,
          afterReply: answer.afterReply,
        })),
      });
      yield { type: "done", entry };
    }
  }

  /**
   * Stores what the turn did as `failed` and releases the claim. After Stop the
   * claim is already gone and the turn already marked `stopped`, so this writes nothing.
   */
  async function endEarly(stopped: boolean) {
    // The record says how the turn ended, as stored; never awaited past its own error handling.
    await recorder?.end(stopped ? { reason: "stopped" } : { reason: "failed" });
    const stored = partial as { messages: BetaMessageParam[]; entries: ThreadEntry[] } | null;
    try {
      if (!stored || stopped) throw new ClaimLostError();
      await finishTurn(
        owner,
        thread.id,
        {
          messages: stored.messages,
          entries: stored.entries.map((entry, index, all) =>
            index === all.length - 1 && entry.kind === "turn"
              ? { ...entry, status: "failed", ...(failure ? { error: failure } : {}) }
              : entry,
          ),
          contextTokens,
        },
        input.claim,
      );
    } catch {
      await releaseTurn(owner, thread.id, input.claim).catch(() => {});
    }
  }
}

/**
 * Where each answer card goes among the turn's replies: after the replies of
 * the messages up to the one whose `run_query` call made it, as it streamed.
 */
function placeAnswers(messages: readonly BetaMessageParam[], answers: readonly Answer[]) {
  const position = new Map<string, number>();
  let replies = 0;
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    if (textOf(message)) replies += 1;
    if (typeof message.content === "string") continue;
    for (const block of message.content)
      if (block.type === "tool_use") position.set(block.id, replies);
  }
  // A corrected query with the same title replaces the card it corrects.
  const latest = answers.filter(
    (answer, index) => !answers.slice(index + 1).some((later) => later.title === answer.title),
  );
  return latest.map((answer) => ({
    ...answer,
    afterReply: position.get(answer.answerId) ?? replies,
  }));
}
