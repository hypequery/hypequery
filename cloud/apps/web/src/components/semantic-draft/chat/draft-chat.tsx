"use client";
import Link from "next/link";
import { useMemo } from "react";
import { AnswerSourceProvider, TurnReply } from "@hypequery/embed/internal/ui";
import { draftAnswers } from "@/components/assistant/answer-source";
import { AssistantChat, type AssistantChatConfig } from "@/components/assistant/assistant-chat";
import { AssistantQuestions, openQuestionsIndex } from "@/components/assistant/assistant-questions";
import { ErrorNotice } from "@/components/ui/error-notice";
import { traceHref } from "@/lib/dashboards/routes";
import { currentRowsAnswerNotes } from "@/lib/datasets/current-rows";
import type { DraftWorkingCopy } from "../use-draft-working-copy";
import { ChangeSetCard } from "./change-set-card";
import { ChecksCard } from "./checks-card";
import { DocumentWritesNote } from "./document-writes-note";
import type { DraftChat as DraftChatState } from "./use-draft-chat";

const STARTERS = [
  { label: "We run an online shop" },
  { label: "We sell a SaaS subscription" },
  { label: "We are a marketplace" },
];

/**
 * Chat into a draft (design "the app · 1"): the shared assistant chat with
 * what is specific to a draft. Each turn shows what the assistant did and its
 * change set, which waits for approval (or, with auto-apply, is in the draft
 * with undo). Applied changes are saved; staging follows on its own. `config`
 * adds or overrides, e.g. for onboarding.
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
