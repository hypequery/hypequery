"use client";

import type { ReactNode } from "react";
import { RiCheckLine as Found, RiSubtractLine as Missing } from "@remixicon/react";
import type { AnswerReading, ReadingCheck, ReadingPart } from "@hypequery/embed/internal/ui";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { CorrectMenu } from "./correct-menu";
import { CorrectionForm } from "./correction-form";
import { correctionsFor, type Correcting } from "./correction-options";
import { ConfidenceBadge, OriginBadge, originOf } from "./explain-badges";
import type { StagedCorrection } from "./use-save-fix";
import { VerifiedReading } from "./verified-reading";

const CHECKS: Record<ReadingCheck["source"], string> = {
  glossary: "Glossary",
  field: "Field synonyms",
};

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
export function PartPath({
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
