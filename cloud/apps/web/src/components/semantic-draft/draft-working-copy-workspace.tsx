"use client";
import { BackgroundRunPanel } from "@/components/semantic-draft/setup/background-run-panel";
import { ColumnSemanticsPanel } from "@/components/semantic-draft/checks/column-semantics-panel";
import { useOnboardingStep } from "@/components/onboarding/funnel-tracker";
import { DataModelSkeleton } from "@/components/datasets/data-model-skeleton";
import { DraftChatSkeleton } from "./draft-content-skeleton";
import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import {
  RiChat1Line as MessageSquare,
  RiRefreshLine as RefreshCw,
  RiLayoutColumnLine as SplitLayout,
} from "@remixicon/react";
import { Button, IconButton } from "@/components/ui/button";
import { TraceView } from "@/components/assistant/trace/trace-view";
import { useTracePane } from "@/components/assistant/trace/use-trace-pane";
import { confirmLeavingUnsaved } from "./use-unsaved-changes-guard";
import { ErrorNotice } from "@/components/ui/error-notice";
import { DraftMeasureEditor } from "./editor/draft-measure-editor";
import type { DraftState } from "@/lib/semantic-draft/draft-state";
import { useDraftWorkingCopy } from "./use-draft-working-copy";
import { useDraftChat } from "./chat/use-draft-chat";
import { useAutoStaging } from "./checks/use-auto-staging";
import { DraftChat, DraftChatHeader } from "./chat/draft-chat";
import {
  ChatSuggestion,
  ChatSuggestions,
  ConversationNotice,
  type ChatStarter,
} from "@hypequery/embed/internal/ui";
import { useSetupConversation } from "@/components/semantic-draft/setup/setup-conversation";
import { useApprovalMode } from "@/components/assistant/approval-mode";
import { FirstDeploymentProgress } from "./first-deployment-progress";
import { DraftWorkspacePanes } from "./draft-workspace-panes";
import { takeChatHandoff } from "./chat/chat-handoff";
import { gateFixRequest } from "@/lib/semantic-draft/fix-request";
import { DraftOnboardingIssues } from "@/components/semantic-draft/checks/onboarding-issues";
import { NotIncluded } from "@/components/semantic-draft/setup/not-included";
import type { DocumentRequest } from "@/lib/semantic-draft/client/chat-events";
import { useChatEvents } from "./chat/use-chat-events";
import { SetupStep } from "@/components/semantic-draft/setup/setup-step";
import { EditingDraftChip } from "@/components/semantic-draft/chat/editing-draft-chip";
import { RepositoryStartHint } from "@/components/semantic-draft/setup/repository-start-hint";
import { ReadyBanner } from "@/components/semantic-draft/setup/ready-banner";
import { QueriesBanner } from "@/components/semantic-draft/setup/queries-banner";
import { openQuestionsIndex } from "@/components/assistant/assistant-questions";
import { HeldMeasureGroups } from "./checks/held-measure-groups";

export function DraftWorkingCopyWorkspace(props: {
  draftId: string | null;
  /** The draft as the page loaded it: the workspace opens on it without loading it again. */
  initialState?: DraftState | null;
  onDraftLoaded?: (draft: DraftState) => void;
  onDraftCreated: (id: string) => void;
  doneHref: string;
  doneLabel: string;
  showModelEditor?: boolean;
  initialView?: "model" | "chat";
  firstDeployment?: boolean;
}) {
  const model = useDraftWorkingCopy(props);
  const pathname = usePathname();
  const firstDeployment = props.firstDeployment || model.state?.liveContract === null;
  const codeOnboarding = model.state?.onboardingDeployment === "code";
  useOnboardingStep(firstDeployment ? "model" : undefined);
  const [view, setView] = useState<"chat" | "model">(props.initialView ?? "chat");
  const [splitOpen, setSplit] = useState(false);
  // The Data Model page is the model on its own: no split with the chat there, until
  // something on the page (a glossary action) asks the chat to do something.
  const [chatRequested, setChatRequested] = useState(false);
  const splitAllowed = pathname !== "/datasets" || chatRequested;
  const split = splitAllowed && splitOpen;
  useEffect(() => {
    const viewport = window.matchMedia("(min-width: 768px)");
    const resize = () => {
      if (!viewport.matches) setSplit(false);
    };
    viewport.addEventListener("change", resize);
    return () => viewport.removeEventListener("change", resize);
  }, []);
  // A link to a document shows it beside the chat, or instead of it on a phone.
  const [documentRequest, setDocumentRequest] = useState<DocumentRequest | null>(null);
  const [hasLocalChanges, setHasLocalChanges] = useState(false);
  // An answer's trace beside the chat, in the pane the model editor otherwise takes.
  const tracePane = useTracePane();
  const traceOpen = tracePane.target !== null;
  const [started, setStarted] = useState<string | null>(null);
  // The review tools stay behind their chips until asked for, so the chat isn't buried.
  const [reviewTool, setReviewTool] = useState<"checks" | "columns" | null>(null);
  const [approval, setApproval] = useApprovalMode(model.state?.deploymentDraftId ?? null);
  // The first model is reviewed as a whole before its first publish, so setup applies edits directly.
  const chat = useDraftChat(model, { approval: firstDeployment ? "auto" : approval });
  const setup = useSetupConversation(model, chat, firstDeployment);
  // Saving prepares staging, in the chat and the Data Model alike.
  const staging = useAutoStaging(model);
  const handedOff = useRef(false);
  // Open the model beside the chat the first time a first-time setup has a dataset to show.
  const datasetCount = model.state?.draft.datasets.length ?? 0;
  // Decided once the draft has loaded: a draft that already has datasets doesn't auto-open.
  const autoOpened = useRef<boolean | null>(model.state ? datasetCount > 0 : null);
  const loaded = Boolean(model.state);
  useEffect(() => {
    if (!loaded) return;
    if (autoOpened.current === null) autoOpened.current = datasetCount > 0;
    if (autoOpened.current || datasetCount === 0 || !firstDeployment || !props.showModelEditor)
      return;
    autoOpened.current = true;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time: show the first dataset
    if (window.matchMedia("(min-width: 768px)").matches) setSplit(true);
  }, [loaded, datasetCount, firstDeployment, props.showModelEditor]);
  // Findings, holds and questions steer this chat; document links open the Documents view.
  useChatEvents({
    send: chat.send,
    setInput: chat.setInput,
    readOnly: model.readOnly,
    // A request for the chat while only the model shows: put the chat beside it (or in front, on a phone).
    onReveal: props.showModelEditor
      ? () => {
          if (split || view === "chat") return;
          if (window.matchMedia("(min-width: 768px)").matches) {
            setChatRequested(true);
            setSplit(true);
          } else setView("chat");
        }
      : undefined,
    onOpenDocument: props.showModelEditor
      ? (document) => {
          setDocumentRequest({ document });
          if (window.matchMedia("(min-width: 768px)").matches) setSplit(true);
          else setView("model");
        }
      : undefined,
  });
  const fixWithAI = async () => {
    if (model.busy || model.checking || model.readOnly) return;
    const request = gateFixRequest(model.checked?.gates ?? model.state?.gates ?? []);
    if (request)
      await chat.send(request, {
        recheck: true,
        displayText: "Please fix the validation errors in this draft.",
      });
  };

  // A change asked for on Published runs here once the draft has loaded.
  // If it can't be sent (a read-only draft), it waits in the composer instead.
  const loadedDraft = model.state?.deploymentDraftId;
  const { send, setInput } = chat;
  const ready = Boolean(loadedDraft) && !model.busy && !chat.loading;
  useEffect(() => {
    if (!ready || !loadedDraft || handedOff.current || (view !== "chat" && !split)) return;
    handedOff.current = true;
    const handoff = takeChatHandoff(loadedDraft);
    if (!handoff) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time arrival notice
    if (handoff.started) setStarted(model.state!.name);
    void send(handoff.message).then((sent) => {
      if (!sent) setInput(handoff.message);
    });
  }, [ready, loadedDraft, view, split, send, setInput, model.state]);

  // Only a draft that never loaded replaces the workspace; a failed refresh keeps it.
  if (model.loadError && !model.state)
    return (
      <ErrorNotice message={model.loadError} onRetry={() => void model.reload()} className="p-5" />
    );
  // One loading state until the draft, chat history and analysis status are in. It is a
  // skeleton, not a chat turn: this only fetches saved state, so nothing is being read yet.
  // A page that passes its draft (`initialState`) skips the draft's part of it.
  if (!model.state || setup?.loading) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {firstDeployment ? (
          <FirstDeploymentProgress
            code={codeOnboarding}
            tables={model.state?.schema.tables.length ?? null}
            hasDatasets={false}
          />
        ) : null}
        {props.showModelEditor && view === "model" ? <DataModelSkeleton /> : <DraftChatSkeleton />}
      </div>
    );
  }
  const showEditor = props.showModelEditor && (split || view === "model") && !traceOpen;
  // The Data Model page, like a dashboard, offers "Edit with chat": the chat opens beside it.
  const chatToggle =
    props.showModelEditor && pathname === "/datasets" ? (
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="hidden md:inline-flex"
        aria-pressed={split}
        onClick={() => {
          setChatRequested(!split);
          setSplit(!split);
        }}
      >
        <MessageSquare aria-hidden="true" />
        {split ? "Close chat" : "Edit with chat"}
      </Button>
    ) : null;
  const splitControl =
    chatToggle ??
    (props.showModelEditor && splitAllowed ? (
      <IconButton
        variant="ghost"
        tooltip={split ? "Close split view" : "Split view"}
        aria-pressed={split}
        className="hidden size-8 text-text-dim md:inline-flex"
        onClick={() => {
          // Closing the split on the chat closes the editor: ask first if an edit isn't saved yet.
          if (split && view === "chat" && !confirmLeavingUnsaved()) return;
          // On the Data Model page the chat leaves again with its split.
          if (split && pathname === "/datasets") setChatRequested(false);
          setSplit((current) => !current);
        }}
      >
        <SplitLayout aria-hidden className="size-4" />
      </IconButton>
    ) : null);
  const review = props.showModelEditor ? (
    <DraftMeasureEditor
      // Review's breadcrumb leads back to where it was opened: the chat, or the Data Model.
      reviewHref={`/datasets/review?draft=${encodeURIComponent(model.state.deploymentDraftId)}${pathname === "/chat" ? "&from=chat" : ""}`}
      model={model}
      active={showEditor}
      compact={split}
      documentRequest={documentRequest}
      viewActions={firstDeployment ? undefined : splitControl}
      onDirtyChange={setHasLocalChanges}
      staging={staging}
    />
  ) : null;
  // During first-time setup the conversation asks; checks and decisions follow the draft.
  const setupDone = !setup || model.state.draft.datasets.length > 0;
  // While the assistant asks or replies, setup shows no card of its own.
  // A reply in progress counts too: "Change it" and fixes are still being worked on.
  const assistantAsking = openQuestionsIndex(chat.entries) >= 0 || chat.loading || chat.running;
  // Later drafts can run and review the checks setup already ran; each opens from a chip.
  const toggleReviewTool = (tool: "checks" | "columns") =>
    setReviewTool((open) => (open === tool ? null : tool));
  const unverified = model.state.heldMeasures ?? [];
  const reviewTools: ChatStarter[] =
    !firstDeployment && setupDone && model.state.draft.datasets.length
      ? [
          {
            // Verification doesn't hold a published project's draft back; this is where to review it.
            label: unverified.length
              ? `Review ${unverified.length} unverified measure${unverified.length === 1 ? "" : "s"}`
              : "Check this model against your data",
            onSelect: () => toggleReviewTool("checks"),
          },
          { label: "Set the unit for each measure", onSelect: () => toggleReviewTool("columns") },
        ]
      : [];
  // The chat shows starters only until the first turn; after it the chips follow the turns.
  const hasTurns = chat.entries.some((entry) => entry.kind === "turn");
  const traceTarget = tracePane.target;
  const traceContent = traceTarget ? (
    <TraceView
      key={traceTarget.answerId}
      answerId={traceTarget.answerId}
      selected={traceTarget.partId}
      onSelect={tracePane.select}
      onAnswer={(answerId) => tracePane.open(answerId)}
      onClose={tracePane.close}
      draft={{
        draftId: model.state.deploymentDraftId,
        onChanged: () => void model.reload(),
        onOpen: tracePane.close,
      }}
    />
  ) : null;
  // A flagged answer's trace opens beside the draft's chat, not on a page that leaves the draft.
  // Narrow, or with edits not saved yet, it opens as a page, which asks before leaving.
  const openTrace = (answerId: string) => {
    if (hasLocalChanges || !window.matchMedia("(min-width: 768px)").matches) return false;
    tracePane.open(answerId);
    return true;
  };
  const conversation = (
    <>
      <DraftChat
        model={model}
        chat={chat}
        onFixWithAI={() => void fixWithAI()}
        onOpenTrace={openTrace}
        config={{
          ...(firstDeployment ? {} : { approval: { mode: approval, onChange: setApproval } }),
          ...(reviewTools.length ? { starters: reviewTools } : {}),
          ...(setup
            ? {
                intro: setup.intro,
                ...(setup.onSend
                  ? {
                      onSend: setup.onSend,
                      starters: [],
                      placeholder: setup.placeholder,
                      disabled: !setup.ready,
                    }
                  : {}),
              }
            : {}),
          // Every draft runs discovery, so its findings (and holds) need answering here too.
          afterEntries: (
            <>
              {setupDone ? (
                <>
                  {reviewTools.length && reviewTool === "checks" ? (
                    <>
                      {unverified.length ? (
                        <section
                          aria-label="Unverified measures"
                          className="space-y-2 rounded-xl border border-border bg-card p-4 text-base"
                        >
                          <h3 className="font-semibold">Unverified measures</h3>
                          <p className="text-base text-muted-foreground">
                            hypequery couldn&apos;t confirm these numbers a second way for this
                            version of the draft. They still publish; run the checks below, or ask
                            the assistant about one, to clear them.
                          </p>
                          <HeldMeasureGroups measures={unverified} className="text-base" />
                        </section>
                      ) : null}
                      <BackgroundRunPanel model={model} blocked={hasLocalChanges || chat.loading} />
                    </>
                  ) : null}
                  {reviewTools.length && reviewTool === "columns" ? (
                    <ColumnSemanticsPanel model={model} />
                  ) : null}
                  {/* Setup shows it beside the analysis; later drafts have no analysis above. */}
                  {!setup && model.state.draft.datasets.length ? (
                    <NotIncluded state={model.state} />
                  ) : null}
                  {firstDeployment ? (
                    <SetupStep
                      model={model}
                      staging={staging}
                      code={codeOnboarding}
                      waiting={assistantAsking}
                      onFix={(request) => chat.send(request)}
                    />
                  ) : !assistantAsking ? (
                    <DraftOnboardingIssues model={model} />
                  ) : null}
                  {reviewTools.length && hasTurns ? (
                    <ChatSuggestions>
                      {reviewTools.map((tool) => (
                        <ChatSuggestion key={tool.label} onClick={tool.onSelect}>
                          {tool.label}
                        </ChatSuggestion>
                      ))}
                    </ChatSuggestions>
                  ) : null}
                </>
              ) : null}
            </>
          ),
          notice:
            started || model.loadError ? (
              <>
                {started ? (
                  <ConversationNotice>
                    Production is locked, so this chat started draft{" "}
                    <span className="font-mono">{started}</span> and switched you to it
                  </ConversationNotice>
                ) : null}
                {model.loadError ? (
                  <ErrorNotice
                    message={`Couldn't refresh the draft: ${model.loadError}`}
                    onRetry={() => void model.reload()}
                  />
                ) : null}
              </>
            ) : null,
          toolbarStart: <EditingDraftChip name={model.state.name} firstPublish={firstDeployment} />,
          toolbarEnd: (
            <>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-6 gap-1 rounded-md px-1.5 text-xs text-muted-foreground [&_svg]:size-3.5"
                disabled={model.readOnly || model.busy}
                onClick={model.rescan}
                title="Read your ClickHouse tables and columns again"
              >
                <RefreshCw />
                <span className="hidden lg:inline">Rescan tables</span>
              </Button>
            </>
          ),
        }}
      />
    </>
  );
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      {!showEditor ? (
        <DraftChatHeader
          model={model}
          staging={staging}
          viewActions={firstDeployment ? undefined : splitControl}
        />
      ) : null}
      {firstDeployment ? (
        <FirstDeploymentProgress
          code={codeOnboarding}
          actions={splitControl}
          tables={model.state.schema.tables.length}
          hasDatasets={model.state.draft.datasets.length > 0}
          reviewHref={
            !codeOnboarding && staging.kind === "ready" && model.state.draft.datasets.length
              ? `/datasets/review?draft=${encodeURIComponent(model.state.deploymentDraftId)}&from=chat`
              : undefined
          }
        />
      ) : null}
      {/* Until the first dataset, the CLI is one step away for a model kept in a repository. */}
      {firstDeployment &&
      !codeOnboarding &&
      !model.readOnly &&
      model.state.draft.datasets.length === 0 ? (
        <RepositoryStartHint />
      ) : null}
      <QueriesBanner down={chat.queriesDown} />
      {/* Pinned, not appended after each reply; the header's Review & publish does the same. */}
      {firstDeployment &&
      !codeOnboarding &&
      staging.kind === "ready" &&
      model.state.draft.datasets.length ? (
        <ReadyBanner state={model.state} />
      ) : null}
      <DraftWorkspacePanes
        split={split || traceOpen}
        chat={conversation}
        content={traceContent ?? (split || view !== "chat" ? review : null)}
      />
    </div>
  );
}
