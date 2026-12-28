"use client";
import { QuestionStepper, type StepperQuestion } from "@/components/assistant/question-stepper";
import { TellAssistant } from "@/components/assistant/tell-assistant";
import { chosenOf } from "@/lib/chat/questions";
import type { DraftState } from "@/lib/semantic-draft/draft-state";
import type { NumberFinding } from "@/lib/semantic-draft/evidence/number-findings";
import {
  findingSubject,
  worthKnowingMessage,
} from "@/lib/semantic-draft/client/worth-knowing-answers";
import { sendToChat } from "@/lib/semantic-draft/client/chat-events";
import { plural } from "@/lib/text/format";
import { FindingText } from "./finding-text";

/**
 * What still changes a number and has a choice to make or a fix to apply, the
 * ones with a one-click fix first. Leaves out the ones the member `skipped`.
 */
export function worthKnowing(
  findings: readonly NumberFinding[],
  skipped: ReadonlySet<string> = new Set(),
) {
  return findings
    .filter(
      (finding) => !finding.addressed && !skipped.has(finding.id) && (finding.ask || finding.fix),
    )
    .map((finding, index) => ({ finding, index }))
    .sort(
      (a, b) =>
        Number(Boolean(b.finding.fix)) - Number(Boolean(a.finding.fix)) || a.index - b.index,
    )
    .map(({ finding }) => finding);
}

// A finding with only a fix (one currency to record) offers that fix or leaving it.
const askOf = (finding: NumberFinding) =>
  finding.ask ?? {
    options: [finding.fix!.label, "Leave as is"],
    recommended: finding.fix!.label,
    explains: undefined,
  };

const questionOf = (finding: NumberFinding): StepperQuestion => {
  const ask = askOf(finding);
  return {
    id: finding.id,
    header: finding.table,
    question: finding.summary.replaceAll("`", ""),
    options: ask.options.map((label) => ({
      label,
      ...(ask.explains?.[label] ? { description: ask.explains[label]!.replaceAll("`", "") } : {}),
    })),
    recommended: ask.recommended,
    extra: (
      <p className="text-muted-foreground">
        <FindingText text={finding.effect} />
      </p>
    ),
  };
};

/**
 * Where setup ends, beside the coverage note: each finding that changes a
 * number as a question, with its fix recommended and "Leave as is" or Skip to
 * ignore it. The choices go to the assistant as one request, and the findings
 * left without one to `onSkip`, so setup moves on. Decision 0014's
 * measure review queue (C2) later starts here.
 */
export function WorthKnowing({
  state,
  disabled,
  skipped,
  onSkip,
}: {
  state: DraftState;
  disabled?: boolean;
  skipped?: ReadonlySet<string>;
  onSkip: (findingIds: readonly string[]) => void;
}) {
  const findings = worthKnowing(state.numberFindings ?? [], skipped);
  if (!findings.length) return null;
  return (
    <section aria-label="Worth knowing" className="space-y-2">
      <p className="text-base font-medium">
        Worth knowing: {plural(findings.length, "thing")} that{" "}
        {findings.length === 1 ? "changes" : "change"} your numbers
      </p>
      <QuestionStepper
        // A changed set of findings starts again from the first.
        key={findings.map((finding) => finding.id).join()}
        questions={findings.map(questionOf)}
        disabled={disabled}
        submitLabel="Apply choices"
        tell={(question) => {
          const finding = findings.find((item) => item.id === question.id)!;
          return <TellAssistant subject={findingSubject(finding)} disabled={disabled} />;
        }}
        onSubmit={(answers) => {
          const request = worthKnowingMessage(findings, answers);
          if (request) sendToChat(request);
          onSkip(answers.filter((answer) => !chosenOf(answer).length).map(({ id }) => id));
        }}
      />
    </section>
  );
}
