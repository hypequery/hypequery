"use client";
import { isUploadDatabase } from "@/lib/uploads/upload-database";
import { NotIncluded } from "./not-included";
import { useEffect, useReducer, useRef, useState } from "react";
import { TurnReply, TurnUser } from "@hypequery/embed/internal/ui";
import { Button } from "@/components/ui/button";
import { ErrorNotice } from "@/components/ui/error-notice";
import type { DraftChat as DraftChatState } from "@/components/semantic-draft/chat/use-draft-chat";
import type { DraftWorkingCopy } from "@/components/semantic-draft/use-draft-working-copy";
import type { SetupAnswers } from "@/lib/semantic-draft/setup/setup-answers";
import { setupRequest, setupTables, tablesForDescription } from "@/lib/semantic-draft/setup/setup";
import { SetupAnalysisProgress } from "./setup-analysis-progress";
import { SetupTablePicker } from "./setup-table-picker";
import { useAnalysis } from "./use-setup-analysis";
import { useSetupAnswers } from "./use-setup-answers";
import { DocumentWritesNote } from "@/components/semantic-draft/chat/document-writes-note";
import { draftFetch } from "@/lib/semantic-draft/client/fetch";
import type { QuestionAnswer } from "@/lib/chat/questions";
import {
  heldJoins,
  preDraftIssueAnswers,
  preDraftQuestions,
  preDraftRequest,
} from "@/lib/semantic-draft/setup/pre-draft";
import { PreDraftQuestions } from "./pre-draft-questions";
import { initialSetup, setupPhase, setupReducer } from "./setup-phase";
import { schemaDatabases } from "@hypequery/onboard-engine/table-ref";

const OPENING_QUESTION = "What does your business do, and which numbers matter most?";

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
    try {
      const current = latest.current!;
      if (!current.businessProfile.summary?.trim()) {
        const response = await draftFetch(
          current.deploymentDraftId,
          "/api/semantic-draft/business-profile",
          {
            method: "PATCH",
            json: {
              revision: current.revision,
              profile: { ...current.businessProfile, summary: text },
            },
          },
        );
        // The answer is also kept with the setup answers, so drafting goes on without it.
        if (response.ok) await model.reload();
      }
      setup.setAnswers({
        ...answers,
        description: text,
        tables: tablesForDescription(tables, text),
      });
    } finally {
      setPending(null);
    }
  };

  const analyse = async () => {
    dispatch({ type: "save-tables" });
    try {
      if (!(await setup.save(picked))) throw new Error("Could not save your tables.");
      if (!(await analysis.start(latest.current!.revision)))
        throw new Error("Could not start the analysis.");
      dispatch({ type: "analysis-started" });
    } catch (failure) {
      dispatch({
        type: "fail",
        error: failure instanceof Error ? failure.message : "Could not start the analysis.",
        retry: "analyse",
      });
    }
  };

  const draft = async (asked: string | null = null) => {
    if (drafting.current) return;
    drafting.current = true;
    dispatch({ type: "draft" });
    try {
      if (!(await setup.save(picked))) throw new Error("Could not save your answers.");
      dispatch({ type: "draft-sent" });
      // With no joins listed and nothing asked, the request is the setup answers alone.
      const sent = await chat.send([setupRequest(picked), asked].filter(Boolean).join("\n\n"), {
        displayText: `Draft a model from ${picked.tables.join(", ")}.`,
      });
      if (!sent) throw new Error("Could not start the draft.");
    } catch (failure) {
      dispatch({
        type: "fail",
        error: failure instanceof Error ? failure.message : "Could not start the draft.",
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
    let revision = latest.current!.revision;
    for (const candidateId of heldJoins(asked, chosen)) {
      const response = await draftFetch(
        latest.current!.deploymentDraftId,
        "/api/semantic-draft/join-candidates",
        { method: "POST", json: { action: "reject", revision, candidateId } },
      ).catch(() => null);
      // A held join that isn't recorded is still left out by the draft request.
      if (response?.ok) revision = ((await response.json()) as { revision: number }).revision;
    }
    // Finding answers are saved as decisions, exactly as answers after the draft are.
    let savedIssues: string | null = null;
    const issueAnswers = preDraftIssueAnswers(asked, chosen);
    if (issueAnswers.length) {
      const response = await draftFetch(
        latest.current!.deploymentDraftId,
        "/api/semantic-draft/issues",
        { method: "POST", json: { revision, answers: issueAnswers } },
      ).catch(() => null);
      // Unsaved answers still reach the draft request as text.
      if (response?.ok) {
        const saved = (await response.json()) as { revision: number; request: string };
        revision = saved.revision;
        savedIssues = saved.request;
      }
    }
    if (revision !== latest.current!.revision) await model.reload();
    // Kept joins are added after check_join; the rest were recorded as rejected above.
    askedRequest.current = preDraftRequest(asked, chosen, savedIssues);
    await draft(askedRequest.current);
  };
  // A draft keeps the schema it was created with. If the connection now reads
  // other databases (changed after the draft was made), re-read it once.
  const schemaChecked = useRef(false);
  const schemaDatabase = state ? schemaDatabases(state.schema).join(",") : undefined;
  useEffect(() => {
    if (!enabled || !schemaDatabase || started || run || schemaChecked.current) return;
    schemaChecked.current = true;
    void fetch("/api/clickhouse/connection", { cache: "no-store" })
      .then((response) => (response.ok ? response.json() : null))
      .then((body: { connection?: { database?: string; databases?: string[] } } | null) => {
        const connection = body?.connection;
        if (!connection?.database) return;
        const databases = (
          connection.databases?.length ? connection.databases : [connection.database]
        ).join(",");
        if (databases !== schemaDatabase) model.rescan();
      })
      .catch(() => undefined);
  }, [enabled, schemaDatabase, started, run, model]);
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

  const databases = schemaDatabases(state.schema);
  const welcome = (
    <TurnReply>
      <p>
        Welcome. I can see {tables.length} table{tables.length === 1 ? "" : "s"} in{" "}
        {databases.every(isUploadDatabase)
          ? "your data"
          : databases.map((database, index, all) => (
              <span key={database}>
                {index ? (index === all.length - 1 ? " and " : ", ") : null}
                <code>{database}</code>
              </span>
            ))}
        .
      </p>
      {!described ? <p className="font-semibold">{OPENING_QUESTION}</p> : null}
    </TurnReply>
  );

  const intro = (
    <>
      {welcome}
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

function SetupAlert({
  message,
  actions,
}: {
  message: string;
  actions: { label: string; disabled?: boolean; onClick: () => void }[];
}) {
  return (
    <TurnReply>
      <div className="space-y-2 text-base">
        <ErrorNotice message={message} />
        <div className="flex flex-wrap gap-2 pl-6">
          {actions.map((action) => (
            <Button
              key={action.label}
              type="button"
              size="sm"
              variant="outline"
              disabled={action.disabled}
              onClick={action.onClick}
            >
              {action.label}
            </Button>
          ))}
        </div>
      </div>
    </TurnReply>
  );
}
