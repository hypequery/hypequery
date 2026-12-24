"use client";
import { answersMessage, answersSummary, type AskedQuestion } from "@/lib/chat/questions";
import { tellMessage } from "@/lib/semantic-draft/client/chat-events";
import { TellAssistant } from "@/components/assistant/tell-assistant";
import { QuestionStepper } from "./question-stepper";

/**
 * The assistant's `ask_user` questions; the answers go back as the member's
 * next message. "Tell the assistant…" under each sends free text about that
 * question instead, e.g. when none of the options fits.
 */
export function AssistantQuestions({
  questions,
  disabled,
  send,
}: {
  questions: readonly AskedQuestion[];
  disabled?: boolean;
  send: (text: string, options: { displayText: string }) => Promise<unknown>;
}) {
  return (
    <QuestionStepper
      questions={questions}
      disabled={disabled}
      tell={(question) => (
        <TellAssistant
          subject={`the question “${question.question}”`}
          disabled={disabled}
          onSend={(text) =>
            send(tellMessage(`the question “${question.question}”`, text), {
              displayText: `${question.header}: ${text.trim()}`,
            })
          }
        />
      )}
      onSubmit={async (answers) => {
        await send(answersMessage(questions, answers), {
          displayText: answersSummary(questions, answers),
        });
      }}
    />
  );
}

/** Only the newest turn's questions are open; later messages answer or pass them over. */
export function openQuestionsIndex(
  entries: readonly ({ kind: string; questions?: readonly AskedQuestion[] } | object)[],
) {
  const last = entries.length - 1;
  const entry = entries[last] as { kind?: string; questions?: unknown; pending?: unknown };
  return entry && entry.kind === "turn" && !("pending" in entry) && entry.questions ? last : -1;
}
