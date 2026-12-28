"use client";

import { useState } from "react";
import { usePathname } from "next/navigation";
import {
  RiChat1Line as Chat,
  RiLayoutColumnLine as SplitLayout,
  RiRefreshLine as RefreshCw,
} from "@remixicon/react";
import { ChatSuggestion, ChatSuggestions, ConversationNotice } from "@hypequery/embed/internal/ui";
import { draftReviewHrefFrom } from "@/components/app/workspace-selection";
import { AssistantKeyNotice } from "@/components/assistant/assistant-key-notice";
import { useApprovalMode } from "@/components/assistant/approval-mode";
import { openQuestionsIndex } from "@/components/assistant/assistant-questions";
import { TraceView } from "@/components/assistant/trace/trace-view";
import { useTracePane } from "@/components/assistant/trace/use-trace-pane";
import { DataModelSkeleton } from "@/components/datasets/data-model-skeleton";
import { useOnboardingStep } from "@/components/onboarding/funnel-tracker";
import { NotIncluded } from "@/components/semantic-draft/setup/not-included";
import { QueriesBanner } from "@/components/semantic-draft/setup/queries-banner";
import { ReadyBanner } from "@/components/semantic-draft/setup/ready-banner";
import { AssistantUnavailableBanner } from "@/components/semantic-draft/setup/assistant-unavailable-banner";
import { RepositoryStartHint } from "@/components/semantic-draft/setup/repository-start-hint";
import { useSetupConversation } from "@/components/semantic-draft/setup/setup-conversation";
import { SetupStep } from "@/components/semantic-draft/setup/setup-step";
import { Button, IconButton } from "@/components/ui/button";
import { ErrorNotice } from "@/components/ui/error-notice";
import type { DocumentRequest } from "@/lib/semantic-draft/client/chat-events";
import type { DraftState } from "@/lib/semantic-draft/draft-state";
import { gateFixRequest } from "@/lib/semantic-draft/fix-request";
import { cn } from "@/lib/utils";
import { DraftChat } from "./chat/draft-chat";
import { DraftChatHeader } from "./chat/draft-chat-header";
import { EditingDraftChip } from "./chat/editing-draft-chip";
import { useChatEvents } from "./chat/use-chat-events";
import { useChatHandoff } from "./chat/use-chat-handoff";
import { useDraftChat } from "./chat/use-draft-chat";
import { DraftOnboardingIssues } from "./checks/onboarding-issues";
import { useAutoStaging } from "./checks/use-auto-staging";
import { useReviewTools } from "./checks/use-review-tools";
import { DraftChatSkeleton } from "./draft-content-skeleton";
import { DraftWorkspacePanes } from "./draft-workspace-panes";
import { DraftMeasureEditor } from "./editor/draft-measure-editor";
import { FirstDeploymentProgress } from "./first-deployment-progress";
import { isWide, useDraftPanes, type DraftView } from "./use-draft-panes";
import { useDraftWorkingCopy } from "./use-draft-working-copy";
import { useShowFirstDataset } from "./use-show-first-dataset";

/**
 * One draft's chat and model, on the chat page or the Data Model page. A
 * project's first draft also has the setup conversation and its steps.
 */
export function DraftWorkingCopyWorkspace(props: {
  draftId: string | null;
  /** The draft as the page loaded it: the workspace opens on it without loading it again. */
  initialState?: DraftState | null;
  onDraftLoaded?: (draft: DraftState) => void;
  onDraftCreated: (id: string) => void;
  showModelEditor?: boolean;
  initialView?: DraftView;
  firstDeployment?: boolean;
}) {
  const model = useDraftWorkingCopy(props);
  const pathname = usePathname();
  const firstDeployment = props.firstDeployment || model.state?.liveContract === null;
  const codeOnboarding = model.state?.onboardingDeployment === "code";
  useOnboardingStep(firstDeployment ? "model" : undefined);
  // The Data Model page opens on the model alone, with "Edit with chat" for the rest.
  const modelPage = pathname === "/datasets";
  const { view, split, reveal, otherOpen, toggleOther } = useDraftPanes(
    props.initialView ?? "chat",
  );
  // A link to a document shows it beside the chat, or instead of it on a phone.
  const [documentRequest, setDocumentRequest] = useState<DocumentRequest | null>(null);
  const [hasLocalChanges, setHasLocalChanges] = useState(false);
  // An answer's trace beside the chat, in the pane the model editor otherwise takes.
  const tracePane = useTracePane();
  const traceOpen = tracePane.target !== null;
  const [approval, setApproval] = useApprovalMode(model.state?.deploymentDraftId ?? null);
  // The first model is reviewed as a whole before its first publish, so setup applies edits directly.
  const chat = useDraftChat(model, { approval: firstDeployment ? "auto" : approval });
  const setup = useSetupConversation(model, chat, firstDeployment);
  // Saving prepares staging, in the chat and the Data Model alike.
  const staging = useAutoStaging(model);
  // Open the model beside the chat the first time a first-time setup has a dataset to show.
  useShowFirstDataset(model.state ? model.state.draft.datasets.length : null, () => {
    if (firstDeployment && props.showModelEditor && isWide()) reveal("model");
  });
  // Findings, holds and questions steer this chat; document links open the Documents view.
  useChatEvents({
    chat,
    ...(props.showModelEditor
      ? {
          onReveal: () => reveal("chat"),
          onOpenDocument: (document) => {
            setDocumentRequest({ document });
            reveal("model");
          },
        }
      : {}),
  });
  const startedDraft = useChatHandoff(model, chat, view === "chat" || split);
  const fixWithAI = async () => {
    if (model.busy || model.checking || model.readOnly) return;
    const request = gateFixRequest(model.checked?.gates ?? model.state?.gates ?? []);
    if (request)
      await chat.send(request, {
        recheck: true,
        displayText: "Please fix the validation errors in this draft.",
      });
  };

  const hasDatasets = Boolean(model.state?.draft.datasets.length);
  // During first-time setup the conversation asks; checks and decisions follow the draft.
  const setupDone = !setup || hasDatasets;
  const reviewTools = useReviewTools({
    model,
    enabled: !firstDeployment && hasDatasets,
    blocked: hasLocalChanges || chat.loading,
  });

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
  const splitControl = !props.showModelEditor ? null : modelPage ? (
    <Button
      type="button"
      size="sm"
      variant="outline"
      aria-pressed={otherOpen}
      onClick={toggleOther}
    >
      <Chat aria-hidden="true" />
      {otherOpen ? "Close chat" : "Edit with chat"}
    </Button>
  ) : (
    <IconButton
      variant="ghost"
      tooltip={split ? "Close split view" : otherOpen ? "Back to chat" : "Split view"}
      aria-pressed={otherOpen}
      // On a phone it only leads back, from a document the chat linked to.
      className={cn("size-8 text-text-dim", !otherOpen && "hidden md:inline-flex")}
      onClick={toggleOther}
    >
      <SplitLayout aria-hidden className="size-4" />
    </IconButton>
  );
  const { deploymentDraftId, assistantUnavailable } = model.state;
  // Review's breadcrumb leads back to where it was opened: the chat, or the Data Model.
  const reviewHref = draftReviewHrefFrom(pathname, deploymentDraftId);
  const review = props.showModelEditor ? (
    <DraftMeasureEditor
      reviewHref={reviewHref}
      model={model}
      active={showEditor}
      compact={split}
      documentRequest={documentRequest}
      viewActions={firstDeployment ? undefined : splitControl}
      onDirtyChange={setHasLocalChanges}
      staging={staging}
    />
  ) : null;
  // While the assistant asks or replies, setup shows no card of its own.
  // A reply in progress counts too: "Change it" and fixes are still being worked on.
  const assistantAsking = openQuestionsIndex(chat.entries) >= 0 || chat.loading || chat.running;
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
        draftId: deploymentDraftId,
        onChanged: () => {
          void model.reload();
          void chat.refresh();
        },
        onOpen: tracePane.close,
      }}
    />
  ) : null;
  // A flagged answer's trace opens beside the draft's chat, not on a page that leaves the draft.
  // Narrow, or with edits not saved yet, it opens as a page, which asks before leaving.
  const openTrace = (answerId: string) => {
    if (hasLocalChanges || !isWide()) return false;
    tracePane.open(answerId);
    return true;
  };
  const readyToPublish =
    firstDeployment && !codeOnboarding && staging.kind === "ready" && hasDatasets;
  const conversation = (
    <DraftChat
      model={model}
      chat={chat}
      onFixWithAI={() => void fixWithAI()}
      onOpenTrace={openTrace}
      config={{
        ...(firstDeployment ? {} : { approval: { mode: approval, onChange: setApproval } }),
        ...(reviewTools.chips.length ? { starters: reviewTools.chips } : {}),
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
        // Until a first model has a dataset, the banner above says it and points to the ways on.
        ...(assistantUnavailable && setupDone
          ? {
              disabled: true,
              aboveComposer: (
                <AssistantKeyNotice
                  message={assistantUnavailable}
                  {...(modelPage
                    ? {}
                    : { modelHref: `/datasets?draft=${encodeURIComponent(deploymentDraftId)}` })}
                />
              ),
            }
          : {}),
        // Every draft runs discovery, so its findings (and holds) need answering here too.
        afterEntries: (
          <>
            {setupDone ? (
              <>
                {reviewTools.panel}
                {/* Setup shows it beside the analysis; later drafts have no analysis above. */}
                {!setup && hasDatasets ? <NotIncluded state={model.state} /> : null}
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
                {reviewTools.chips.length && hasTurns ? (
                  <ChatSuggestions>
                    {reviewTools.chips.map((tool) => (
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
          startedDraft || model.loadError ? (
            <>
              {startedDraft ? (
                <ConversationNotice>
                  Production is locked, so this chat started draft{" "}
                  <span className="font-mono">{startedDraft}</span> and switched you to it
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
        ),
      }}
    />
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
          hasDatasets={hasDatasets}
          reviewHref={readyToPublish ? reviewHref : undefined}
        />
      ) : null}
      {/* Until the first dataset, the CLI is one step away for a model kept in a repository. */}
      {firstDeployment && !codeOnboarding && !model.readOnly && !hasDatasets ? (
        model.state.assistantUnavailable ? (
          <AssistantUnavailableBanner
            message={model.state.assistantUnavailable}
            {...(modelPage
              ? {}
              : {
                  modelHref: `/datasets?draft=${encodeURIComponent(model.state.deploymentDraftId)}`,
                })}
          />
        ) : (
          <RepositoryStartHint />
        )
      ) : null}
      <QueriesBanner down={chat.queriesDown} />
      {/* Pinned, not appended after each reply; the header's Review & publish does the same. */}
      {readyToPublish ? <ReadyBanner state={model.state} reviewHref={reviewHref} /> : null}
      <DraftWorkspacePanes
        split={split || traceOpen}
        chat={conversation}
        content={traceContent ?? (split || view !== "chat" ? review : null)}
      />
    </div>
  );
}
