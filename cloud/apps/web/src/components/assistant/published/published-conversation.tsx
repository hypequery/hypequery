"use client";
import { AssistantQuestions, openQuestionsIndex } from "@/components/assistant/assistant-questions";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { AssistantChat } from "@/components/assistant/assistant-chat";
import { AddToDashboard } from "@/components/dashboards/pin/add-to-dashboard";
import { EditAnswer } from "@/components/dashboards/pin/edit-answer";
import { DashboardChangeCard } from "@/components/dashboards/chat/dashboard-change-card";
import { DashboardPane } from "@/components/dashboards/chat/dashboard-pane";
import { useDashboardPane } from "@/components/dashboards/chat/use-dashboard-pane";
import { chatHref } from "@/lib/dashboards/routes";
import type { DashboardChange } from "@/lib/dashboards/assistant";
import { AnswerSourceProvider, TurnReply } from "@hypequery/embed/internal/ui";
import { productionAnswers } from "@/components/assistant/answer-source";
import { cloudReadings } from "@/components/assistant/answer-readings";
import { ChatSidePane, type SidePaneTab } from "@/components/assistant/chat-side-pane";
import { TraceView } from "@/components/assistant/trace/trace-view";
import { useFlaggedStep } from "@/components/assistant/trace/use-flagged-step";
import { useTracePane } from "@/components/assistant/trace/use-trace-pane";
import { FlagBar, flagLabel } from "@/components/assistant/trace/flag-bar";
import { ResizablePanes } from "@/components/ui/resizable-panes";
import { useAssistantChat } from "@/components/assistant/use-assistant-chat";
import { PublishedLanding, type PublishedConnection } from "./published-landing";
import { ProposalCard, type ChatDraft } from "@/components/semantic-draft/chat/proposal-card";
import { PublishedCard, type PublishedDatasetSummary } from "./published-welcome";
import { YoureLiveDialog } from "@/components/semantic-draft/review/youre-live-dialog";
import { AssistantKeyNotice } from "@/components/assistant/assistant-key-notice";
import { DASHBOARD_STARTERS, QUESTION_STARTERS, STARTERS } from "./chat-starters";
import { DataSummaryCard } from "./data-summary-card";
import { useDraftHandoff } from "./use-draft-handoff";
import { useTeamReplies } from "./use-team-replies";
import type { PublishedDataSummary } from "@/lib/assistant/published-starters";
import { ErrorNotice } from "@/components/ui/error-notice";
import { MyRequests } from "@/components/assistant/inbox/my-requests";
import type { MyMetricRequest } from "@/lib/assistant/metric-requests";

export type PublishedChatProps = {
  /** Something is published; until then the chat offers to set up the first model. */
  published: boolean;
  /** Questions about this model's own measures; the generic ones when none are given. */
  starters?: readonly { readonly label: string; readonly fill?: string }[];
  drafts: readonly ChatDraft[];
  welcome?: {
    host: string | null;
    datasets: readonly PublishedDatasetSummary[];
    connection?: PublishedConnection;
  } | null;
  /** The chat to open (`?thread=`); a new one when absent. */
  threadId?: string | null;
  /** Published dataset names, offered after `@`. */
  datasets?: readonly string[];
  /** Lines for answer details by dataset, e.g. "Latest version of each row: …". */
  datasetNotes?: Readonly<Record<string, string>>;
  /** What a new chat's "What's in your data" card says; no card without it. */
  summary?: PublishedDataSummary | null;
  /**
   * The member doesn't see the data model (Analysts): no dataset names after
   * `@`, and nothing that offers to change the model.
   */
  modelHidden?: boolean;
  /** Why the assistant can't answer (the instance has no AI key); null when it can. */
  assistantUnavailable?: string | null;
  /** An Analyst's recent metric requests, with the team's replies, on a new chat. */
  myRequests?: readonly MyMetricRequest[];
};

/**
 * The chat on Production: answers, the draft offer for model changes, and
 * dashboard changes. With `dashboard` it sits beside that dashboard and
 * changes only it.
 */
export function PublishedConversation({
  published,
  starters,
  drafts,
  welcome,
  datasets = [],
  datasetNotes,
  summary,
  modelHidden = false,
  assistantUnavailable = null,
  myRequests = [],
  threadId,
  onThread,
  onHandoff,
  initialDashboard = null,
  onDashboardOpen,
  initialTrace = null,
  onTraceOpen,
  hostDashboard,
}: PublishedChatProps & {
  onThread: (id: string) => void;
  onHandoff: () => void;
  /** An answer's trace to open beside the chat from the start (`?trace=`). */
  initialTrace?: string | null;
  /** The trace beside the chat changed, or closed (null): for the URL. */
  onTraceOpen?: (answerId: string | null) => void;
  /** A dashboard to open beside the chat from the start (`?dashboard=`, "Edit with chat"). */
  initialDashboard?: string | null;
  /** The dashboard beside the chat changed, or the pane closed (null): for the URL. */
  onDashboardOpen?: (id: string | null) => void;
  /**
   * The dashboard is already on screen beside the chat, drawn by its own page
   * ("Edit with chat" in place): the chat changes it and says when, and
   * has no pane of its own.
   */
  hostDashboard?: {
    readonly id: string;
    /** The chat changed it: show this revision, or the latest when null (after an undo). */
    readonly onChange: (revision: number | null) => void;
  };
}) {
  const router = useRouter();
  // An answer's trace, in the side pane's slot beside the dashboard's.
  const tracePane = useTracePane(initialTrace);
  const [sideTab, setSideTab] = useState<SidePaneTab>(initialTrace ? "trace" : "dashboard");
  // Bumped when a flagged answer is diagnosed, so its trace re-reads and shows the fix.
  const [traceVersion, setTraceVersion] = useState(0);
  const flagged = useFlaggedStep(tracePane);
  const openTrace = tracePane.open;
  const closeTrace = tracePane.close;
  const traceId = tracePane.target?.answerId ?? null;
  useEffect(() => {
    onTraceOpen?.(traceId);
  }, [traceId, onTraceOpen]);
  // Read again when an explanation opens or closes: a report is sent from there.
  const replies = useTeamReplies(threadId ?? null, `${traceId}:${traceVersion}`);
  // productionAnswers' runQuery is kept, so cards keep their cached rows. Cards explain how
  // they were read from the turn record and open their trace here.
  const answers = useMemo(
    () => ({
      ...productionAnswers,
      ...(datasetNotes ? { datasetNotes } : {}),
      readings: cloudReadings({
        replies,
        activeTrace: sideTab === "trace" ? traceId : null,
        openTrace: (answerId) => {
          openTrace(answerId);
          setSideTab("trace");
        },
        closeTrace,
        // "Correct this" on a chip opens the explanation at that part; Report a problem flags
        // the whole answer for the chat to diagnose.
        report: (answerId, part) => {
          openTrace(answerId, part ? { partId: part.id } : { flagging: true });
          setSideTab("trace");
        },
      }),
    }),
    [datasetNotes, openTrace, closeTrace, sideTab, traceId, replies],
  );
  const [busy, setBusy] = useState(false);
  const chat = useAssistantChat({
    draftId: null,
    threadId,
    busy,
    setBusy,
    readOnly: false,
    onThread,
    openDashboard: () => openDashboard.current,
    onDiagnosis: () => setTraceVersion((current) => current + 1),
    onDashboard: (change: DashboardChange) => {
      if (!hostDashboard) dashboardPane.onDashboard(change);
      // Another dashboard never takes the page over mid-turn: its card's "Open dashboard" opens it.
      else if (change.dashboardId !== hostDashboard.id) return;
      // Opening the dashboard already on screen changed nothing: no reload.
      else if (change.action === "opened") return;
      else hostDashboard.onChange(change.revision);
    },
  });
  /** With the dashboard drawn by its page, another dashboard opens in the chat route. */
  const showDashboard = (id: string, revision: number | null) => {
    if (!hostDashboard) {
      if (revision === null) dashboardPane.reload();
      else dashboardPane.open(id, revision);
    } else if (id === hostDashboard.id) hostDashboard.onChange(revision);
    else router.push(chatHref(chat.threadId ?? null, id));
  };

  // Chat on the left, the dashboard on the right, wherever it was opened from.
  const dashboardPane = useDashboardPane({
    enabled: !hostDashboard,
    busy,
    activity: chat.activity,
    initial: initialDashboard,
  });
  const dashboardId = hostDashboard?.id ?? dashboardPane.pane?.id ?? null;
  // Read when a message is sent, so a change applies to what is open then.
  const openDashboard = useRef(dashboardId);
  useEffect(() => {
    openDashboard.current = dashboardId;
    onDashboardOpen?.(dashboardId);
  }, [dashboardId, onDashboardOpen]);
  // A new chat opened on a dashboard reads as a chat about it.
  const dashboard = dashboardId !== null && chat.entries.length === 0;
  // Only the latest offer is actionable; earlier ones were answered or passed over.
  const lastProposal = chat.entries.reduce(
    (last, entry, index) =>
      entry.kind === "turn" && !("pending" in entry) && entry.proposal ? index : last,
    -1,
  );
  const lastDashboardChange = chat.entries.reduce(
    (last, entry, index) => (entry.kind === "turn" && entry.dashboards?.length ? index : last),
    -1,
  );

  const handoff = useDraftHandoff({ threadId: chat.threadId ?? null, onHandoff });

  const chatColumn = (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <AnswerSourceProvider source={answers}>
        {welcome && published ? (
          <YoureLiveDialog
            canConnect={Boolean(welcome.connection)}
            onChat={
              assistantUnavailable !== null
                ? null
                : () =>
                    window.requestAnimationFrame(() =>
                      document
                        .querySelector<HTMLTextAreaElement>('[data-slot="assistant-chat"] textarea')
                        ?.focus(),
                    )
            }
          />
        ) : null}
        <AssistantChat
          chat={chat}
          config={{
            busy: busy || handoff.starting,
            disabled: assistantUnavailable !== null,
            emptyTitle: dashboard
              ? "Change this dashboard"
              : published
                ? "Ask about your data"
                : "Describe the data model you want",
            emptyDescription: published
              ? undefined
              : "Nothing is published yet. I'll set it up in a draft for you.",
            // A starter sends its question, which nothing could answer.
            starters:
              assistantUnavailable !== null
                ? []
                : dashboard
                  ? DASHBOARD_STARTERS
                  : (starters ?? (modelHidden ? QUESTION_STARTERS : STARTERS)),
            emptyFooter: dashboard ? null : (
              <div className="flex flex-col gap-3">
                {summary ? (
                  <DataSummaryCard
                    summary={summary}
                    disabled={busy || handoff.starting || assistantUnavailable !== null}
                    onAsk={(question) => void chat.send(question)}
                  />
                ) : null}
                {modelHidden ? <MyRequests requests={myRequests} /> : null}
              </div>
            ),
            placeholder: dashboardId
              ? "Change this dashboard: add a tile, change a chart, set a filter…"
              : modelHidden
                ? "Ask about your data, or build a dashboard"
                : "Ask about your data or the model, or describe a change. Type @ for a dataset.",
            mentionOptions: modelHidden ? [] : datasets,
            // The trace's Session band scrolls to the turn that set a part.
            anchorTurns: true,
            // Dashboards live on Production, so only its answers can be pinned.
            // Change an answer in place; "Add to dashboard" pins it as shown.
            answerActions: published
              ? (answer, replace) => (
                  <>
                    {/* AN-V3: a funnel or retention card isn't edited as a query. */}
                    {answer.event ? null : <EditAnswer answer={answer} onChange={replace} />}
                    {/* Pinned, it opens beside the chat: the member stays here. On a
                        dashboard's own page there is no pane, so it says "Added to …" and
                        links there rather than leaving the page unasked. */}
                    <AddToDashboard
                      answer={answer}
                      {...(hostDashboard
                        ? {}
                        : {
                            onOpen: (id: string, revision: number) => showDashboard(id, revision),
                          })}
                    />
                  </>
                )
              : undefined,
            greeting:
              welcome && published ? (
                <TurnReply>
                  <p className="leading-relaxed">
                    Published. Because nothing was live yet, this went out straight away. From now
                    on Production is locked, and changes happen in drafts.
                  </p>
                  {/* What to do next is the You're live dialog; the chat keeps the live answers. */}
                  {welcome.connection ? <PublishedLanding connection={welcome.connection} /> : null}
                  <PublishedCard host={welcome.host} datasets={welcome.datasets} />
                </TurnReply>
              ) : null,
            extras: (entry, index) => (
              <>
                {entry.proposal && index === lastProposal ? (
                  <ProposalCard
                    drafts={drafts}
                    starting={handoff.starting}
                    onStart={() => void handoff.start(entry.proposal!)}
                    onExisting={(draftId) => void handoff.continueIn(draftId, entry.proposal!)}
                  />
                ) : null}
                {entry.dashboards?.length ? (
                  <DashboardChangeCard
                    changes={entry.dashboards}
                    latest={index === lastDashboardChange && !busy}
                    onOpen={(id, revision) => showDashboard(id, revision)}
                    onUndone={(id) => {
                      // Undoing another dashboard beside its page leaves the page where it is.
                      if (!hostDashboard || id === hostDashboard.id) showDashboard(id, null);
                    }}
                  />
                ) : null}
                {entry.questions && index === openQuestionsIndex(chat.entries) ? (
                  <AssistantQuestions
                    questions={entry.questions}
                    disabled={busy || chat.loading}
                    send={chat.send}
                  />
                ) : null}
              </>
            ),
            aboveComposer: (
              <>
                {assistantUnavailable !== null ? (
                  <AssistantKeyNotice
                    message={assistantUnavailable}
                    canFix={!modelHidden}
                    {...(modelHidden || dashboardId ? {} : { modelHref: "/datasets" })}
                  />
                ) : null}
                {flagged.step ? (
                  <FlagBar
                    label={flagLabel(flagged.step.partId)}
                    partId={flagged.step.partId}
                    reason={flagged.reason}
                    onReason={flagged.setReason}
                    onClear={flagged.clear}
                  />
                ) : null}
                {handoff.error ? <ErrorNotice message={handoff.error} /> : null}
              </>
            ),
            // A flagged step goes with the next message, and that turn diagnoses it.
            ...(flagged.step
              ? {
                  onSend: (text: string) => {
                    // The flag's reason is added to the text, so the hook doesn't clear it.
                    chat.setInput("");
                    void chat.send(...flagged.message(text));
                  },
                }
              : {}),
          }}
        />
      </AnswerSourceProvider>
    </div>
  );
  const dashboardContent =
    dashboardPane.pane && !hostDashboard ? (
      <DashboardPane target={dashboardPane.pane} onClose={dashboardPane.close} />
    ) : null;
  const traceTarget = tracePane.target;
  const traceContent = traceTarget ? (
    <TraceView
      key={traceTarget.answerId}
      answerId={traceTarget.answerId}
      selected={traceTarget.partId}
      onSelect={tracePane.select}
      onAnswer={(answerId) => tracePane.open(answerId)}
      onClose={tracePane.close}
      version={traceVersion}
      onReanswer={(text, displayText) => void chat.send(text, { displayText })}
    />
  ) : null;
  const side =
    dashboardContent !== null || traceContent !== null ? (
      <ChatSidePane
        dashboard={dashboardContent}
        trace={traceContent}
        tab={sideTab}
        onTab={setSideTab}
        onBack={() => {
          const shown =
            traceContent && (sideTab === "trace" || !dashboardContent) ? "trace" : "dashboard";
          if (shown === "trace") tracePane.close();
          else dashboardPane.close();
        }}
      />
    ) : null;
  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      {/* Chat on the left, the dashboard or a trace on the right, resizable. */}
      <ResizablePanes
        split={side !== null}
        first={chatColumn}
        second={side}
        breakpoint="lg"
        defaultWidth={42}
        storageKey="hypequery:pane-width:chat-side"
        labels={{
          first: "Chat",
          second: traceContent && sideTab === "trace" ? "Trace" : "Dashboard",
          separator: "Resize the chat and the side pane",
        }}
        // Below lg the pane covers the chat, with Back, as the dashboard pane did.
        // Slides in from the right, the way Claude opens an artifact; no motion if reduced.
        secondClassName="border-l border-border bg-bg duration-200 animate-in fade-in-0 slide-in-from-right-8 motion-reduce:animate-none max-lg:fixed max-lg:inset-x-0 max-lg:bottom-0 max-lg:top-12 max-lg:z-30"
      />
    </div>
  );
}
