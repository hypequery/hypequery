import { chosenOf, type QuestionAnswer } from "@/lib/chat/questions";
import { tellMessage } from "@/lib/semantic-draft/client/chat-events";
import type { NumberFinding } from "../evidence/number-findings";

/** Choices that keep the numbers as they are. */
const KEEPS = new Set(["Leave as is", "Include them"]);

/** A finding as the assistant reads a reference to it. */
export const findingSubject = (finding: NumberFinding) =>
  `the finding “${finding.summary.replaceAll("`", "")}”`;

const where = (finding: NumberFinding) =>
  finding.column ? `${finding.table}.${finding.column}` : finding.table;

/** What the assistant does for one choice, or null when the member skipped it. */
function request(finding: NumberFinding, answer: QuestionAnswer | undefined): string | null {
  const [chosen] = chosenOf(answer);
  if (!chosen) return null;
  // Options with their own request say exactly what changes, including keeping it.
  const own = finding.ask?.requests?.[chosen];
  if (own) return own;
  if (finding.fix && chosen === (finding.ask?.recommended ?? finding.fix.label))
    return finding.fix.request;
  // Recording it under `table.column` marks the finding addressed, so it isn't asked again.
  if (KEEPS.has(chosen))
    return `Leave ${where(finding)} as is, and record in the business-profile caveats that ${where(finding)} was reviewed and kept as it is.`;
  if (answer?.selected.includes(chosen)) return `For ${findingSubject(finding)}: ${chosen}.`;
  return tellMessage(findingSubject(finding), chosen);
}

/** The member's choices on Worth knowing, as one chat request and its short display text. */
export function worthKnowingMessage(
  findings: readonly NumberFinding[],
  answers: readonly QuestionAnswer[],
) {
  const chosen = findings.flatMap((finding) => {
    const answer = answers.find((item) => item.id === finding.id);
    const text = request(finding, answer);
    return text ? [{ finding, text, label: chosenOf(answer)[0]! }] : [];
  });
  if (!chosen.length) return null;
  return {
    message: [
      "What to do about the findings worth knowing:",
      ...chosen.map((item) => `- ${item.text}`),
    ].join("\n"),
    displayText: chosen.map((item) => `${item.finding.table}: ${item.label}`).join(" · "),
  };
}
