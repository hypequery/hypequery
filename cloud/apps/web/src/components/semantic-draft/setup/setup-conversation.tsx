"use client";

import { useEffect, useReducer, useRef, useState } from "react";
import { TurnReply, TurnUser } from "@hypequery/embed/internal/ui";
import { DocumentWritesNote } from "@/components/semantic-draft/chat/document-writes-note";
import type { DraftChat as DraftChatState } from "@/components/semantic-draft/chat/use-draft-chat";
import type { DraftWorkingCopy } from "@/components/semantic-draft/use-draft-working-copy";
import type { QuestionAnswer } from "@/lib/chat/questions";
import { errorMessage } from "@/lib/client/error-message";
import { draftJson } from "@/lib/semantic-draft/client/fetch";
import {
  heldJoins,
  preDraftIssueAnswers,
  preDraftQuestions,
  preDraftRequest,
} from "@/lib/semantic-draft/setup/pre-draft";
import { setupRequest, setupTables, tablesForDescription } from "@/lib/semantic-draft/setup/setup";
import type { SetupAnswers } from "@/lib/semantic-draft/setup/setup-answers";
import { NotIncluded } from "./not-included";
import { PreDraftQuestions } from "./pre-draft-questions";
import { SetupAlert } from "./setup-alert";
import { SetupAnalysisProgress } from "./setup-analysis-progress";
import { initialSetup, setupPhase, setupReducer } from "./setup-phase";
import { SetupTablePicker } from "./setup-table-picker";
import { SetupWelcome } from "./setup-welcome";
import { useSchemaRecheck } from "./use-schema-recheck";
import { useAnalysis } from "./use-setup-analysis";
import { useSetupAnswers } from "./use-setup-answers";

/**
 * First-time setup as a conversation: what the business does (also the start
 * of the business context document) and which tables to analyse. Once the
 * analysis is in, the model is drafted; definition questions come after,
 * from the assistant, one at a time.
 */
export function useSetupConversation(
  model: DraftWorkingCopy,
  chat: DraftChatState,
  enabled: boolean,
) {
  const setup = useSetupAnswers(model);
  const state = model.state;
  // The draft's revision moves while setup saves; requests read the newest one.
  const latest = useRef(state);
  useEffect(() => {
    latest.current = state;
  });
  const analysis = useAnalysis(model);
  const tables = state ? setupTables(state.schema) : [];
  const answers = setup.answers;
  const started = chat.entries.length > 0 || (state?.draft.datasets.length ?? 0) > 0;
  const [pending, setPending] = useState<string | null>(null);
  /** Messages sent after the opening answer, shown as their own turns (saved into the description). */
  const [notes, setNotes] = useState<string[]>([]);
  const description = pending ?? answers.description;
  const described = Boolean(description.trim());

  const [local, dispatch] = useReducer(setupReducer, initialSetup);
  /** Re-entrancy only: the phase below is what setup is doing. */
  const drafting = useRef(false);
  /** The pre-draft answers as sent, so "Try again" keeps them. */
  const askedRequest = useRef<string | null>(null);

  // A run whose evidence a schema re-read wiped no longer stands: setup analyses again.
  const run = analysis.run && !analysis.stale ? analysis.run : null;
  // Completed and reloaded: the draft state holds the run's findings and join checks.
  const analysed = analysis.ready || started;
  // Asked before the first draft only when the evidence can't settle it and it changes a number.
  const questions =
    state && analysis.ready && !started && !local.answered
      ? preDraftQuestions(state, answers.tables, answers.description)
      : [];
  const phase = setupPhase(
    { described, running: Boolean(run), analysed, asking: questions.length > 0, started },
    local,
  );
  // Open findings on the chosen tables are handled in the draft and mentioned once.
  const findings = (state?.onboardingIssues ?? [])
    .filter((issue) => answers.tables.includes(issue.table) && !issue.resolution)
    .map((issue) => issue.finding);

  // Tables the app can't model yet are never analysed or drafted, even if picked earlier.
  const picked = {
    ...answers,
    tables: answers.tables.filter((name) => !tables.find((table) => table.name === name)?.blocked),
  };
  const update = (patch: Partial<SetupAnswers>) => setup.setAnswers({ ...answers, ...patch });

  /** The opening answer starts the business context document and pre-ticks matching tables. */
  const describe = async (text: string) => {
    setPending(text);
    const current = latest.current!;
    if (!current.businessProfile.summary?.trim()) {
      try {
        await draftJson("/api/semantic-draft/business-profile", {
          draftId: current.deploymentDraftId,
          method: "PATCH",
          json: {
            revision: current.revision,
            profile: { ...current.businessProfile, summary: text },
          },
          fallback: "Could not save your business context.",
        });
        await model.reload();
      } catch {
        /* The answer is kept with the setup answers too, so setup goes on without this. */
      }
    }
    setup.setAnswers({ ...answers, description: text, tables: tablesForDescription(tables, text) });
    setPending(null);
  };

  const analyse = async () => {
    dispatch({ type: "save-tables" });
    try {
      const saved = await setup.save(picked);
      if (saved === null) throw new Error("Could not save your tables.");
      // The saved revision may not have rendered yet; another change may have moved past it.
      await analysis.start(Math.max(saved, latest.current!.revision));
      dispatch({ type: "analysis-started" });
    } catch (failure) {
      dispatch({
        type: "fail",
        error: errorMessage(failure, "Could not start the analysis."),
        retry: "analyse",
      });
    }
  };

  const draft = async (asked: string | null = null) => {
    if (drafting.current) return;
    drafting.current = true;
    dispatch({ type: "draft" });
    try {
      if ((await setup.save(picked)) === null) throw new Error("Could not save your answers.");
      dispatch({ type: "draft-sent" });
      // With no joins listed and nothing asked, the request is the setup answers alone.
      const sent = await chat.send([setupRequest(picked), asked].filter(Boolean).join("\n\n"), {
        displayText: `Draft a model from ${picked.tables.join(", ")}.`,
      });
      if (!sent) throw new Error("Could not start the draft.");
    } catch (failure) {
      dispatch({
        type: "fail",
        error: errorMessage(failure, "Could not start the draft."),
        retry: "draft",
      });
    } finally {
      drafting.current = false;
    }
  };
  /** The pre-draft answers: joins left out are recorded as rejected, then the draft is built from the answers. */
  const answerPreDraft = async (chosen: QuestionAnswer[]) => {
    const asked = questions;
    dispatch({ type: "answer" });
    const { deploymentDraftId: draftId } = latest.current!;
    let { revision } = latest.current!;
    const record = <T extends { revision: number }>(path: string, body: object) =>
      draftJson<T>(path, {
        draftId,
        json: { revision, ...body },
        fallback: "Could not save your answers.",
      }).then(
        (saved) => {
          revision = saved.revision;
          return saved;
        },
        // Whatever isn't recorded still reaches the draft, as text in its request.
        () => null,
      );
    for (const candidateId of heldJoins(asked, chosen))
      await record("/api/semantic-draft/join-candidates", { action: "reject", candidateId });
    // Finding answers are saved as decisions, exactly as answers after the draft are.
    const issueAnswers = preDraftIssueAnswers(asked, chosen);
    const savedIssues = issueAnswers.length
      ? await record<{ revision: number; request: string }>("/api/semantic-draft/issues", {
          answers: issueAnswers,
        })
      : null;
    if (revision !== latest.current!.revision) await model.reload();
    // Kept joins are added after check_join; the rest were recorded as rejected above.
    askedRequest.current = preDraftRequest(asked, chosen, savedIssues?.request ?? null);
    await draft(askedRequest.current);
  };
  useSchemaRecheck(model, enabled && !started && !run);
  // Tables chosen in an earlier schema can't be saved; choose again from this one.
  const staleTables = answers.tables.some((name) => !tables.some((table) => table.name === name));
  useEffect(() => {
    if (!enabled || started || run || !staleTables || model.busy || setup.saving) return;
    update({ tables: tablesForDescription(tables, answers.description) });
  });

  // Drafts as soon as the analysis is in, unless something must be asked first: once per
  // entry into "analysed". A failure moves the phase on, so it never re-fires on its own.
  useEffect(() => {
    if (enabled && phase.kind === "analysed") void draft(askedRequest.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, phase.kind]);

  if (!state || !enabled) return null;
  const working =
    phase.kind === "analysing" && phase.saving
      ? "Saving your tables"
      : phase.kind === "drafting" && phase.saving
        ? "Saving your answers"
        : null;
  const busy = Boolean(working) || model.busy || setup.saving || Boolean(pending);

  // Notes sent here show as their own turns, not glued onto the opening answer.
  const shownDescription = notes.reduceRight(
    (text, note) => (text.endsWith(`\n\n${note}`) ? text.slice(0, -note.length - 2) : text),
    description,
  );

  const intro = (
    <>
      <SetupWelcome schema={state.schema} tableCount={tables.length} described={described} />
      {described ? <TurnUser>{shownDescription}</TurnUser> : null}
      {/* Setup saves the opening answer as the business summary; say so. */}
      {described && !pending && state.businessProfile.summary?.trim() ? (
        <TurnReply>
          <DocumentWritesNote documents={["business"]} />
        </TurnReply>
      ) : null}
      {notes.map((note, index) => (
        <div key={index} className="contents">
          <TurnUser>{note}</TurnUser>
          <TurnReply>
            <p>Added to your business context. I&apos;ll use it when I draft.</p>
          </TurnReply>
        </div>
      ))}
      {described && !started && !pending && analysis.stale ? (
        <TurnReply>
          <p>The tables were re-read since the last analysis, so I&apos;ll analyse them again.</p>
        </TurnReply>
      ) : null}
      {described && !run && !started && !pending ? (
        <SetupTablePicker
          tables={tables}
          chosen={answers.tables}
          onChange={(chosen) => update({ tables: chosen })}
          onAnalyse={() => void analyse()}
          busy={busy || !analysis.loaded}
        />
      ) : null}
      {run ? (
        <SetupAnalysisProgress
          run={run}
          tableCount={picked.tables.length}
          analysed={analysed}
          findings={findings}
        />
      ) : null}
      {phase.kind === "questions" ? (
        <PreDraftQuestions
          questions={questions}
          disabled={busy}
          onSubmit={(chosen) => answerPreDraft(chosen)}
        />
      ) : null}
      {/* What the analysis left out sits with it, not pinned below the conversation. */}
      {state.draft.datasets.length ? <NotIncluded state={state} /> : null}
      {working ? (
        <TurnReply working>
          <p role="status" className="hq-shimmer text-base text-muted-foreground">
            {working}…
          </p>
        </TurnReply>
      ) : null}
      {phase.kind === "failed" ? (
        <SetupAlert
          message={phase.error}
          actions={[
            {
              label: "Try again",
              disabled: busy,
              onClick: () =>
                void (phase.retry === "draft" ? draft(askedRequest.current) : analyse()),
            },
          ]}
        />
      ) : null}
      {setup.error && !started ? (
        <SetupAlert
          message={setup.error}
          actions={[
            { label: "Retry", disabled: busy, onClick: setup.retry },
            // Someone else changed the setup answers: keep theirs instead of these.
            ...(setup.conflict
              ? [
                  {
                    label: "Reload saved answers",
                    disabled: busy,
                    onClick: () => void setup.reload(),
                  },
                ]
              : []),
          ]}
        />
      ) : null}
      {analysis.error && !started ? (
        <SetupAlert
          message={analysis.error}
          actions={[{ label: "Try again", disabled: busy, onClick: analysis.retry }]}
        />
      ) : null}
      {analysis.halted && !started && run ? (
        <SetupAlert
          message={
            run.status === "cancelled"
              ? "The analysis was cancelled before it finished. Resume it to keep the checks already done."
              : (run.reason ?? "The analysis stopped before it finished.")
          }
          actions={[
            { label: "Resume analysis", disabled: busy, onClick: () => void analysis.resume() },
            { label: "Start again", disabled: busy, onClick: () => void analyse() },
          ]}
        />
      ) : null}
    </>
  );

  // The composer answers the opening question; after that it adds context.
  const onSend = started
    ? undefined
    : (text: string) => {
        chat.setInput("");
        if (!described) void describe(text);
        else {
          update({ description: `${answers.description}\n\n${text}` });
          setNotes((current) => [...current, text]);
        }
      };
  return {
    intro,
    onSend,
    placeholder: !described
      ? "Describe your business and the numbers your team watches…"
      : "Add more context…",
    ready: !pending,
    /** The draft is here but the chat or the analysis status is not: keep one loading state. */
    loading: !analysis.loaded || chat.loading,
  };
}
