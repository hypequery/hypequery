"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { RiCloseLine as Close, RiFileList3Line as Logs } from "@remixicon/react";
import { correctionLine, type AnswerReading } from "@hypequery/embed/internal/ui";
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
import { OriginBadge } from "./explain-badges";
import { MarkedQuestion } from "./marked-question";
import { PartPath } from "./part-path";
import type { Correcting } from "./correction-options";
import { DraftStatus } from "./draft-status";
import type { StagedCorrection } from "./use-save-fix";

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

/** What every answer reads besides the question, in words. */
function alsoReadList({ businessContext, earlierTurns }: NonNullable<AnswerReading["alsoRead"]>) {
  const items = [
    ...(businessContext ? ["your business context"] : []),
    ...(earlierTurns
      ? [`${earlierTurns} earlier ${earlierTurns === 1 ? "question" : "questions"} in this chat`]
      : []),
  ];
  return `${items.join(", ") || "nothing else"}.`;
}

type TraceViewProps = {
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
};

/**
 * An answer's explanation: the question, one tab per part of the answer
 * (measures, dimensions, time, filters), and for the selected part its path
 * from your words to the outcome, each step correctable. In the pane beside
 * the chat or at its own page. `footer` is pinned at the bottom.
 */
export function TraceView(props: TraceViewProps) {
  // Keyed: a correction started or saved on one answer isn't the next one's.
  return <AnswerTrace key={props.answerId} {...props} />;
}

function AnswerTrace({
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
}: TraceViewProps) {
  const [refresh, setRefresh] = useState(0);
  const reread = () => setRefresh((current) => current + 1);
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
  const faultId = cause?.nodeId ?? diagnosis?.partId;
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
  const correctedPart = parts.find((candidate) => candidate.id === staged?.partId);
  const undone = () => {
    setStaged(null);
    reread();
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
        partId={faultId}
        phrase={parts.find((candidate) => candidate.id === faultId)?.phrase}
        cause={cause}
        editor={data.editor}
        onReanswer={onReanswer}
        onDone={reread}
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
                  href={`/logs?q=${encodeURIComponent(data.record.assistantRequestId)}&range=365d&source=${data.record.surface === "embed" ? "embedded-chat" : "cloud-chat"}`}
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
            <ErrorNotice message={error} {...(retryable ? { onRetry: reread } : {})} />
          ) : null}
          {loading && !data ? <Skeleton className="h-64 w-full" /> : null}
          {reading?.question ? (
            <div className="flex flex-col gap-1">
              <p className="text-xs text-muted-foreground">Question</p>
              <MarkedQuestion text={reading.question} parts={parts} />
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
                  reread();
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
              Also read for every answer: {alsoReadList(alsoRead)}
            </p>
          ) : null}
          {staged ? (
            <DraftStatus
              answerId={answerId}
              partId={staged.partId}
              partKind={correctedPart?.kind}
              staged={staged}
              onUndone={undone}
              status={reading?.correction ? correctionLine(reading.correction) : undefined}
              {...(onReanswer
                ? {
                    onReanswer: () =>
                      onReanswer(
                        reanswerText(staged.fix, correctedPart?.phrase),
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
