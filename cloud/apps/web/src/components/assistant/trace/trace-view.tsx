"use client";

import { Fragment, useState, type ReactNode } from "react";
import Link from "next/link";
import {
  RiCheckLine as Found,
  RiCloseLine as Close,
  RiFileList3Line as Logs,
  RiSubtractLine as Missing,
} from "@remixicon/react";
import type { AnswerReading, ReadingCheck, ReadingPart } from "@hypequery/embed/internal/ui";
import { correctionLine } from "@hypequery/embed/internal/ui";
import { Button, IconButton } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { ErrorNotice } from "@/components/ui/error-notice";
import { TraceDraftContext, type TraceDraft } from "./trace-draft-context";
import { PaneHeader } from "@/components/ui/pane-header";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { StoredTurnRecord } from "@/lib/chat-record/model";
import { chatHref, traceHref } from "@/lib/dashboards/routes";
import type { Diagnosis } from "@/lib/chat-record/fix";
import { cn } from "@/lib/utils";
import { useTrace } from "./trace-data";
import { FixTray, reanswerText } from "./fix-tray";
import { ConfidenceBadge, OriginBadge, PHRASE_HIGHLIGHT, originOf } from "./explain-badges";
import { VerifiedReading } from "./verified-reading";
import {
  CorrectMenu,
  correctionsFor,
  CorrectionForm,
  DraftStatus,
  type Correcting,
  type StagedCorrection,
} from "./correct";

/** `/chat/trace/<answerId>`: the explanation at its own address. */
export { traceHref };

const ofKind = (record: StoredTurnRecord, kind: string) =>
  record.events.filter((event) => event.kind === kind);

/** The latest diagnosis recorded on this answer, if any. */
function latestDiagnosis(record: StoredTurnRecord, answerId: string) {
  const event = record.events
    .filter((candidate) => candidate.kind === "diagnosis" && candidate.answerId === answerId)
    .at(-1);
  const body = event?.body as { diagnosis?: Diagnosis; partId?: string } | undefined;
  return body?.diagnosis?.causes?.length
    ? { diagnosis: body.diagnosis, ...(body.partId ? { partId: body.partId } : {}) }
    : null;
}

const CHECKS: Record<ReadingCheck["source"], string> = {
  glossary: "Glossary",
  field: "Field synonyms",
};

/** The question, its phrases marked by where each part came from. */
function Question({ text, parts }: { text: string; parts: readonly ReadingPart[] }) {
  const marks = parts
    .filter((part) => part.phrase)
    .flatMap((part) => {
      const at = text.toLocaleLowerCase().indexOf(part.phrase!.toLocaleLowerCase());
      return at === -1 ? [] : [{ at, end: at + part.phrase!.length, part }];
    })
    .sort((a, b) => a.at - b.at)
    .filter((mark, index, all) => index === 0 || mark.at >= all[index - 1]!.end);
  const pieces: ReactNode[] = [];
  let cursor = 0;
  for (const mark of marks) {
    if (mark.at > cursor) pieces.push(text.slice(cursor, mark.at));
    pieces.push(
      <mark
        key={mark.part.id}
        className={cn("rounded px-0.5 text-foreground", PHRASE_HIGHLIGHT[originOf(mark.part)])}
      >
        {text.slice(mark.at, mark.end)}
      </mark>,
    );
    cursor = mark.end;
  }
  pieces.push(text.slice(cursor));
  return <p className="text-base">“{pieces}”</p>;
}

function Step({
  number,
  title,
  badges,
  children,
  footer,
}: {
  number: number;
  title: string;
  badges?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <section
      data-slot="explain-step"
      aria-label={title}
      className="flex flex-col gap-1.5 rounded-lg border border-border bg-card p-3"
    >
      <div className="flex items-center gap-2">
        <p className="min-w-0 flex-1 text-xs text-muted-foreground">
          {number} · {title}
        </p>
        {badges}
      </div>
      {children}
      {footer}
    </section>
  );
}

const Connector = () => <div aria-hidden className="ml-5 h-3 w-px bg-border-strong" />;

/** Scrolls the chat to a turn (`id="turn-N"`). */
function scrollToTurn(turn: number) {
  document.getElementById(`turn-${turn}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
}

/** One part's path: your words, what it found in your definitions, what it chose, the outcome. */
function PartPath({
  answerId,
  part,
  reading,
  outcome,
  editor,
  correcting,
  onCorrect,
  onStaged,
  onUndone,
  onReanswer,
}: {
  answerId: string;
  part: ReadingPart;
  reading: AnswerReading;
  outcome: ReactNode;
  editor: boolean;
  correcting: Correcting | null;
  onCorrect: (correcting: Correcting | null) => void;
  onStaged: (staged: StagedCorrection & { partId: string }) => void;
  onUndone: () => void;
  onReanswer?: ((text: string, displayText: string) => void) | undefined;
}) {
  const origin = originOf(part);
  const asked = origin === "defined" || origin === "inferred";
  const subject = part.phrase ? `“${part.phrase}”` : part.label;
  // A part carried from an earlier question has nothing to correct here.
  const correction = correctionsFor(part).length ? (
    <>
      <div className="flex justify-end pt-1">
        <CorrectMenu part={part} onPick={(kind) => onCorrect({ partId: part.id, kind })} />
      </div>
      {correcting?.partId === part.id ? (
        <CorrectionForm
          answerId={answerId}
          part={part}
          kind={correcting.kind}
          dataset={reading.dataset ?? ""}
          editor={editor}
          onStaged={(staged) => {
            onCorrect(null);
            onStaged({ ...staged, partId: part.id });
          }}
          onUndone={onUndone}
          onCancel={() => onCorrect(null)}
        />
      ) : null}
    </>
  ) : null;
  return (
    <div data-slot="part-path" className="flex flex-col">
      <Step number={1} title="Your words">
        {part.phrase ? (
          <p className="text-base">“{part.phrase}”</p>
        ) : origin === "earlier" ? (
          <p className="text-base text-muted-foreground">
            Not in this question.{" "}
            {part.carriedFrom !== undefined ? (
              <Button
                type="button"
                variant="link"
                size="default"
                className="h-auto p-0 text-base text-accent"
                onClick={() => scrollToTurn(part.carriedFrom!)}
              >
                From turn {part.carriedFrom + 1}
              </Button>
            ) : (
              "From an earlier question."
            )}
          </p>
        ) : (
          <p className="text-base text-muted-foreground">Not in your question.</p>
        )}
      </Step>
      <Connector />
      {asked ? (
        <Step
          number={2}
          title="What it found in your definitions"
          badges={<OriginBadge part={part} />}
          footer={correction}
        >
          <ul className="flex flex-col gap-1">
            {(part.checks ?? []).map((check) => (
              <li
                key={check.source}
                data-found={check.found}
                className={cn(
                  "flex items-start gap-2 text-sm",
                  !check.found && "text-muted-foreground",
                )}
              >
                {check.found ? (
                  <Found aria-label="Found" className="mt-0.5 size-4 shrink-0 text-success" />
                ) : (
                  <Missing aria-label="Not found" className="mt-0.5 size-4 shrink-0" />
                )}
                <span className="min-w-0">
                  {CHECKS[check.source]}: {check.found ? check.detail : "none"}
                </span>
              </li>
            ))}
            <VerifiedReading part={part} editor={editor} />
            {!part.checks?.some((check) => check.found) && !part.verified ? (
              <li className="text-sm text-muted-foreground">
                Nothing your team wrote matched {subject}: it was read from the question&apos;s
                words.
              </li>
            ) : null}
          </ul>
        </Step>
      ) : (
        <Step
          number={2}
          title={origin === "earlier" ? "Where it came from" : "Why it's there"}
          badges={<OriginBadge part={part} />}
          footer={correction}
        >
          <p className="text-sm text-muted-foreground">
            {origin === "earlier"
              ? "Kept from an earlier question in this chat, so the answer stays comparable."
              : !part.source || part.source === "the assistant's choice"
                ? "You didn't ask for this, so the assistant chose it."
                : `You didn't ask for this; it comes from ${part.source}.`}
          </p>
        </Step>
      )}
      <Connector />
      <Step number={3} title="What it chose" badges={<ConfidenceBadge part={part} />}>
        <p className="flex flex-wrap items-baseline gap-x-2 text-base font-medium">
          {part.label}
          {part.field ? (
            <span className="font-mono text-xs font-normal text-muted-foreground">
              {part.field} · {part.kind}
            </span>
          ) : (
            <span className="text-xs font-normal text-muted-foreground">{part.kind}</span>
          )}
        </p>
        {part.reason ? <p className="text-sm text-muted-foreground">Why: “{part.reason}”</p> : null}
        {part.alternatives?.length ? (
          <div className="flex flex-col gap-1">
            {part.alternatives.map((alternative) => (
              <div key={alternative.id} className="flex items-center gap-2 text-sm">
                <span className="min-w-0 flex-1 truncate text-muted-foreground">
                  Also considered: <span className="text-foreground">{alternative.label}</span>
                  {alternative.detail ? ` · ${alternative.detail}` : ""}
                </span>
                {onReanswer ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 shrink-0 px-2 text-sm"
                    onClick={() =>
                      onReanswer(
                        `Answer the same question again. For ${subject}, use “${alternative.label}” instead of “${part.label}”.`,
                        `Re-answer with ${alternative.label}`,
                      )
                    }
                  >
                    Use this instead
                  </Button>
                ) : null}
              </div>
            ))}
          </div>
        ) : null}
      </Step>
      <Connector />
      <Step number={4} title="Outcome">
        {outcome}
      </Step>
    </div>
  );
}

/**
 * An answer's explanation: the question, one tab per part of the answer
 * (measures, dimensions, time, filters), and for the selected part its path
 * from your words to the outcome, each step correctable. In the pane beside
 * the chat or at its own page. `footer` is pinned at the bottom.
 */
export function TraceView({
  answerId,
  version = 0,
  selected,
  onSelect,
  onAnswer,
  onClose,
  footer,
  onReanswer,
  backToChat = false,
  draft = null,
}: {
  answerId: string;
  /** Bump to re-read, e.g. after a correction was saved. */
  version?: number;
  selected?: string | undefined;
  onSelect?: (partId: string | undefined) => void;
  /** Another answer of the same turn, from the picker. */
  onAnswer?: (answerId: string) => void;
  onClose?: () => void;
  footer?: ReactNode;
  /** Sends a normal turn in the chat. */
  onReanswer?: (text: string, displayText: string) => void;
  /** On its own page: back to the chat. */
  backToChat?: boolean;
  /** The draft this trace is open beside: corrections go there, and it reloads after one. */
  draft?: TraceDraft | null;
}) {
  const [refresh, setRefresh] = useState(0);
  const { data, error, retryable, loading } = useTrace(answerId, version + refresh);
  const [correcting, setCorrecting] = useState<Correcting | null>(null);
  const [staged, setStaged] = useState<(StagedCorrection & { partId?: string }) | null>(null);
  const answers = data
    ? ofKind(data.record, "answer").map((event) => ({
        id: String(event.body.answerId),
        title: String(event.body.title ?? "Answer"),
        dataset: String(event.body.dataset ?? ""),
      }))
    : [];
  const answer = answers.find((candidate) => candidate.id === answerId) ?? answers[0];
  const diagnosis = data ? latestDiagnosis(data.record, answerId) : null;
  const cause = diagnosis?.diagnosis.causes[0];
  const result =
    data && answer
      ? data.record.events.find(
          (event) => event.kind === "query.result" && event.answerId === answer.id,
        )
      : undefined;
  const queryAttempts = data
    ? ofKind(data.record, "query.attempt").filter((event) => event.body.display === "answer").length
    : 0;
  const reading = data?.reading ?? null;
  const parts = reading?.parts ?? [];
  const part = parts.find((candidate) => candidate.id === selected) ?? parts[0];
  // Shown right after a correction is saved here, not rebuilt each time the panel opens:
  // the toast and the draft keep it.
  const shownCorrection = staged;
  const undone = () => {
    setStaged(null);
    setRefresh((current) => current + 1);
  };
  const rowCount = typeof result?.body.rowCount === "number" ? result.body.rowCount : undefined;
  const outcome = answer ? (
    <p className="text-base">
      {answer.title}
      <span className="text-muted-foreground">
        {" · "}
        {[
          answer.dataset,
          ...(rowCount === undefined ? [] : [`${rowCount} ${rowCount === 1 ? "row" : "rows"}`]),
          `${Math.max(queryAttempts, 1)} ${queryAttempts > 1 ? "queries" : "query"}`,
          ...(result?.body.truncated === true ? ["first rows only"] : []),
        ].join(" · ")}
      </span>
    </p>
  ) : null;
  const tray =
    footer ??
    (cause && onReanswer && data ? (
      <FixTray
        answerId={answerId}
        partId={cause.nodeId ?? diagnosis?.partId}
        phrase={
          parts.find((candidate) => candidate.id === (cause.nodeId ?? diagnosis?.partId))?.phrase
        }
        cause={cause}
        editor={data.editor}
        onReanswer={onReanswer}
        onDone={() => setRefresh((current) => current + 1)}
      />
    ) : null);
  const link =
    typeof window === "undefined"
      ? traceHref(answerId)
      : window.location.origin + traceHref(answerId);
  const alsoRead = reading?.alsoRead;
  return (
    <TraceDraftContext.Provider value={draft}>
      <div data-slot="trace-view" className="flex min-h-0 flex-1 flex-col">
        <PaneHeader>
          <span className="min-w-0 flex-1 truncate text-base font-semibold">
            How this was answered
          </span>
          {answers.length > 1 && onAnswer ? (
            <Select value={answer?.id ?? ""} onValueChange={onAnswer}>
              <SelectTrigger aria-label="Answer" className="h-8 w-[200px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {answers.map((candidate, index) => (
                  <SelectItem key={candidate.id} value={candidate.id}>
                    {index + 1} of {answers.length}: {candidate.title}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}
          {backToChat && data?.record.threadId ? (
            <Link
              href={chatHref(data.record.threadId, null, answerId)}
              className="text-base text-accent hover:underline"
            >
              Back to the chat
            </Link>
          ) : null}
          <span data-slot="trace-actions" className="flex items-center gap-0.5">
            <CopyButton value={link} label="Copy link" iconOnly />
            {data?.record.assistantRequestId ? (
              <IconButton
                asChild
                variant="ghost"
                tooltip="Open in Logs"
                className="size-8 text-muted-foreground [&_svg]:size-4"
              >
                <Link
                  href={`/logs?q=${encodeURIComponent(data.record.assistantRequestId)}&range=7d&source=${data.record.surface === "embed" ? "embedded-chat" : "cloud-chat"}`}
                >
                  <Logs aria-hidden />
                </Link>
              </IconButton>
            ) : null}
            {onClose ? (
              <IconButton
                type="button"
                variant="ghost"
                tooltip="Close"
                className="size-8 [&_svg]:size-4"
                onClick={onClose}
              >
                <Close aria-hidden />
              </IconButton>
            ) : null}
          </span>
        </PaneHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
          {answer ? (
            <h2 className="text-base font-semibold text-balance">{answer.title}</h2>
          ) : error ? null : (
            <Skeleton aria-label="Loading the explanation" className="h-6 w-40" />
          )}
          {error ? (
            <ErrorNotice
              message={error}
              {...(retryable ? { onRetry: () => setRefresh((current) => current + 1) } : {})}
            />
          ) : null}
          {loading && !data ? <Skeleton className="h-64 w-full" /> : null}
          {reading?.question ? (
            <div className="flex flex-col gap-1">
              <p className="text-xs text-muted-foreground">Question</p>
              <Question text={reading.question} parts={parts} />
            </div>
          ) : null}
          {parts.length ? (
            <div role="tablist" aria-label="Parts of the answer" className="flex flex-wrap gap-1.5">
              {parts.map((candidate) => (
                <Button
                  key={candidate.id}
                  type="button"
                  variant="outline"
                  size="sm"
                  role="tab"
                  aria-selected={candidate.id === part?.id}
                  data-slot="part-tab"
                  className={cn(
                    "h-auto max-w-full gap-1.5 px-2 py-1 text-sm font-normal",
                    candidate.id === part?.id
                      ? "border-border-strong bg-card text-foreground"
                      : "border-border text-muted-foreground",
                  )}
                  onClick={() => {
                    setCorrecting(null);
                    onSelect?.(candidate.id);
                  }}
                >
                  <span className="truncate">{candidate.label}</span>
                  <OriginBadge part={candidate} />
                </Button>
              ))}
            </div>
          ) : null}
          {part && reading ? (
            <div role="tabpanel" aria-label={part.label}>
              <PartPath
                key={part.id}
                answerId={answerId}
                part={part}
                reading={reading}
                outcome={outcome}
                editor={Boolean(data?.editor)}
                correcting={correcting}
                onCorrect={setCorrecting}
                onStaged={(next) => {
                  setStaged(next);
                  setRefresh((current) => current + 1);
                }}
                onUndone={undone}
                onReanswer={onReanswer}
              />
            </div>
          ) : data && !reading ? (
            <p className="text-base text-muted-foreground">
              {answer
                ? "This answer was made before the assistant explained how it read questions. Its queries are in Logs."
                : "This turn made no answer card. What it did is in Logs."}
            </p>
          ) : null}
          {alsoRead ? (
            <p data-slot="also-read" className="text-xs text-muted-foreground">
              Also read for every answer:{" "}
              {[
                alsoRead.businessContext ? "your business context" : null,
                alsoRead.earlierTurns
                  ? `${alsoRead.earlierTurns} earlier ${alsoRead.earlierTurns === 1 ? "question" : "questions"} in this chat`
                  : null,
              ]
                .filter(Boolean)
                .map((item, index, all) => (
                  <Fragment key={item}>
                    {item}
                    {index < all.length - 1 ? ", " : "."}
                  </Fragment>
                ))}
              {!alsoRead.businessContext && !alsoRead.earlierTurns ? "nothing else." : null}
            </p>
          ) : null}
          {shownCorrection ? (
            <DraftStatus
              answerId={answerId}
              partId={shownCorrection.partId}
              partKind={parts.find((candidate) => candidate.id === shownCorrection.partId)?.kind}
              staged={shownCorrection}
              onUndone={undone}
              status={reading?.correction ? correctionLine(reading.correction) : undefined}
              {...(onReanswer
                ? {
                    onReanswer: () =>
                      onReanswer(
                        reanswerText(
                          shownCorrection.fix,
                          parts.find((candidate) => candidate.id === shownCorrection.partId)
                            ?.phrase,
                        ),
                        "Re-answer with the correction",
                      ),
                  }
                : {})}
            />
          ) : null}
        </div>
        {tray ? <div className="shrink-0 border-t border-border">{tray}</div> : null}
      </div>
    </TraceDraftContext.Provider>
  );
}
