"use client";
import { AssistantQuestions, openQuestionsIndex } from "@/components/assistant/assistant-questions";
import Link from "next/link";
import { useMemo, type ReactNode } from "react";
import { RiSparklingLine as Sparkles } from "@remixicon/react";
import { ErrorNotice } from "@/components/ui/error-notice";
import { Button } from "@/components/ui/button";
import { WorkspaceHeaderContent } from "@/components/app/workspace-header";
import { AssistantChat, type AssistantChatConfig } from "@/components/assistant/assistant-chat";
import { AnswerSourceProvider, TurnReply } from "@hypequery/embed/internal/ui";
import { draftAnswers } from "@/components/assistant/answer-source";
import { currentRowsAnswerNotes } from "@/lib/datasets/current-rows";
import { ChangeSetCard } from "./change-set-card";
import { traceHref } from "@/lib/dashboards/routes";
import { DocumentWritesNote } from "./document-writes-note";
import { FailingChecksList, failingGates } from "../checks/failing-checks";
import type { DraftChat as DraftChatState } from "./use-draft-chat";
import type { DraftWorkingCopy } from "../use-draft-working-copy";
import type { StagingStatus } from "../checks/use-auto-staging";
import { StagingStatusLabel } from "../checks/staging-status";
import {
  hasChangesToReview,
  NO_CHANGES_TO_REVIEW,
  ReviewPublishButton,
} from "../review/review-publish-button";

const STARTERS = [
  { label: "We run an online shop" },
  { label: "We sell a SaaS subscription" },
  { label: "We are a marketplace" },
];

/** The header's save and staging status, and Review & publish, portalled into the shell. */
export function DraftChatHeader({
  model,
  staging,
  viewActions,
}: {
  model: DraftWorkingCopy;
  staging: StagingStatus;
  viewActions?: ReactNode;
}) {
  const state = model.state;
  const changed = useMemo(() => (state ? hasChangesToReview(state) : true), [state]);
  return (
    <WorkspaceHeaderContent
      context={null}
      actions={
        state && !model.readOnly && state.onboardingDeployment !== "code" ? (
          <span className="flex items-center gap-3">
            <span role="status" aria-live="polite" className="flex items-center gap-2 text-base">
              <StagingStatusLabel
                status={staging}
                failing={failingGates(model)}
                contract={state.draft}
              />
            </span>
            <ReviewPublishButton
              href={
                state.draft.datasets.length && changed
                  ? `/datasets/review?draft=${encodeURIComponent(state.deploymentDraftId)}&from=chat`
                  : undefined
              }
              reason={
                state.draft.datasets.length
                  ? NO_CHANGES_TO_REVIEW
                  : "Add a dataset before reviewing and publishing"
              }
            />
            {viewActions}
          </span>
        ) : (
          viewActions
        )
      }
    />
  );
}

/** Shown when staging's checks fail, with the failing gates and Fix with AI. */
function ChecksCard({ model, onFixWithAI }: { model: DraftWorkingCopy; onFixWithAI: () => void }) {
  const failing = (model.checked?.gates ?? []).filter((gate) => !gate.ok);
  if (!model.publishError && !failing.length) return null;
  // A connection failure: the fix is the connection, not the model, so no Fix with AI.
  if (!model.publishError && failing.every((gate) => gate.unreachable))
    return (
      <div className="flex flex-col gap-1.5 text-base">
        <ErrorNotice message="Couldn't reach ClickHouse." onRetry={() => void model.runChecks()} />
        <p className="pl-6 text-muted-foreground">
          {failing[0]?.issues[0]?.message.replace(/^ClickHouse: /, "")} Checks can&apos;t run until
          the connection works. A ClickHouse Cloud service that was idle can take up to a minute to
          wake; checks try again automatically. If it keeps failing, check the connection.
        </p>
        <div className="pl-4">
          <Button asChild variant="ghost" size="sm">
            <Link href="/settings/clickhouse">Connection settings</Link>
          </Button>
        </div>
      </div>
    );
  return (
    <div
      role="alert"
      className="flex flex-col gap-2 rounded-xl border border-destructive/30 bg-card px-3.5 py-3 text-base"
    >
      <p className="font-medium">{model.publishError ?? "Some checks are not passing yet."}</p>
      {failing.length ? <FailingChecksList gates={failing} contract={model.state?.draft} /> : null}
      {failing.some((gate) => gate.accessDenied) ? (
        <p className="text-muted-foreground">
          ClickHouse refused this user access to a table. Grant it SELECT on the tables the model
          uses, then try again.
        </p>
      ) : null}
      {failing.length ? (
        <div className="flex gap-2">
          {failing.every((gate) => gate.accessDenied) ? (
            <Button asChild variant="outline" size="sm">
              <Link href="/settings/clickhouse">Connection settings</Link>
            </Button>
          ) : (
            <Button type="button" variant="outline" size="sm" onClick={onFixWithAI}>
              <Sparkles />
              Fix with AI
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => model.setPublishError(null)}
          >
            Dismiss
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/**
 * Chat into a draft (design "the app · 1"): the shared assistant chat with
 * what is specific to a draft. Each turn shows what the assistant did and its
 * change set, which waits for approval (or, with auto-apply, is in the draft
 * with undo). Applied changes are saved; staging follows on its own. `config` adds or overrides, e.g. for onboarding.
 */
export function DraftChat({
  model,
  chat,
  onFixWithAI,
  onOpenTrace,
  config = {},
}: {
  model: DraftWorkingCopy;
  chat: DraftChatState;
  onFixWithAI: () => void;
  /** Opens an answer's trace beside the chat; false when it can't, and the link goes to its page. */
  onOpenTrace?: (answerId: string) => boolean;
  config?: AssistantChatConfig;
}) {
  const state = model.state!;
  const empty = state.draft.datasets.length === 0;
  const datasets = state.draft.datasets.length;
  const openQuestions = openQuestionsIndex(chat.entries);
  // Answer cards in a draft run on its staging release, never Production.
  const base = useMemo(() => draftAnswers(state.deploymentDraftId), [state.deploymentDraftId]);
  // Same runQuery, so a model edit doesn't drop the cards' cached rows.
  const answers = useMemo(
    () => ({ ...base, datasetNotes: currentRowsAnswerNotes(state.draft.datasets) }),
    [base, state.draft.datasets],
  );
  return (
    <AnswerSourceProvider source={answers}>
      <AssistantChat
        chat={chat}
        config={{
          emptyTitle: empty ? "What does your business do?" : "What should change in this draft?",
          emptyDescription: empty
            ? "Tell me about it and I'll turn your tables into a data model."
            : `${datasets} dataset${datasets === 1 ? "" : "s"} so far. I'll propose each change for you to apply, edit or reject.`,
          // A draft with datasets gets its chips from the page (the review tools).
          starters: empty ? STARTERS : [],
          placeholder: "Describe a change to the data model. Type @ to pick a dataset.",
          mentionOptions: state.draft.datasets.map((dataset) => dataset.name),
          busy: model.busy,
          readOnly: model.readOnly,
          extras: (entry, index, live) => (
            <>
              {/* A fix opened from a flagged answer keeps that answer's trace at hand. */}
              {entry.fix ? (
                <details data-slot="fix-origin" className="text-base text-muted-foreground">
                  <summary className="cursor-pointer select-none hover:text-foreground">
                    From a flagged answer{entry.fix.title ? `: ${entry.fix.title}` : ""}
                  </summary>
                  <p className="mt-1">
                    {entry.fix.cause ? `${entry.fix.cause}. ` : ""}
                    <Link
                      className="text-accent hover:underline"
                      href={traceHref(entry.fix.answerId)}
                      onClick={(event) => {
                        const answerId = entry.fix?.answerId;
                        if (!answerId || !onOpenTrace || event.metaKey || event.ctrlKey) return;
                        if (onOpenTrace(answerId)) event.preventDefault();
                      }}
                    >
                      Open its trace ›
                    </Link>
                  </p>
                </details>
              ) : null}
              {entry.changes && !live ? (
                <ChangeSetCard
                  changes={entry.changes}
                  model={model}
                  deciding={chat.deciding === index}
                  onDecide={(decision) => chat.decide(index, decision)}
                />
              ) : null}
              {entry.documents && !live ? <DocumentWritesNote documents={entry.documents} /> : null}
              {entry.questions && !live && index === openQuestions ? (
                <AssistantQuestions
                  questions={entry.questions}
                  disabled={!chat.canSend}
                  send={chat.send}
                />
              ) : null}
            </>
          ),
          afterEntries: (
            <>
              {chat.orphans.map((record, index) =>
                record.before && record.after ? (
                  <TurnReply key={`orphan-${index}`}>
                    <ChangeSetCard
                      changes={{
                        before: record.before,
                        after: record.after,
                        status: "applied",
                        auto: true,
                      }}
                      model={model}
                      failed
                    />
                  </TurnReply>
                ) : null,
              )}
              {config.afterEntries}
            </>
          ),
          aboveComposer: (
            <>
              <ChecksCard model={model} onFixWithAI={onFixWithAI} />
              {model.reviewError ? <ErrorNotice message={model.reviewError} /> : null}
              {config.aboveComposer}
            </>
          ),
          ...withoutSlots(config),
        }}
      />
    </AnswerSourceProvider>
  );
}

/** The config's own values win, except the slots DraftChat composes with its own. */
function withoutSlots(config: AssistantChatConfig) {
  const rest: Partial<Record<keyof AssistantChatConfig, unknown>> = { ...config };
  delete rest.afterEntries;
  delete rest.aboveComposer;
  return rest as AssistantChatConfig;
}
