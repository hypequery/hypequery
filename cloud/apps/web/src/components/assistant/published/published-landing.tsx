"use client";

import { useState } from "react";
import { AnswerCard, AnswerSourceProvider, type TurnAnswer } from "@hypequery/embed/internal/ui";
import { productionAnswers } from "@/components/assistant/answer-source";

export type PublishedConnection = {
  /** The customer origin's MCP URL, where the project is served. */
  mcp: string;
  /** The app-origin MCP URL the team connects to with Admin-approved OAuth. */
  teamMcp?: string;
  queryScope: string;
  canManageKeys: boolean;
  answers: readonly TurnAnswer[];
};

function LiveQuestions({ answers }: { answers: readonly TurnAnswer[] }) {
  // Answer cards cache by source identity. The parent remounts this on project/release changes.
  const [source] = useState(() => ({
    runQuery: (...args: Parameters<typeof productionAnswers.runQuery>) =>
      productionAnswers.runQuery(...args),
  }));
  return (
    <AnswerSourceProvider source={source}>
      {answers.map((answer) => (
        <AnswerCard key={answer.answerId} answer={answer} />
      ))}
    </AnswerSourceProvider>
  );
}

export function PublishedLanding({ connection }: { connection: PublishedConnection }) {
  return (
    <div className="space-y-5">
      <section aria-label="Live questions on your model" className="space-y-3">
        <h2 className="text-lg font-semibold">Live questions on your model</h2>
        {connection.answers.length ? (
          <LiveQuestions key={connection.queryScope} answers={connection.answers} />
        ) : (
          <p className="text-base text-muted-foreground">
            No published measures can be queried with your session. Tenant-scoped data needs a
            tenant through your connected client or embedded chat; endpoint access rules still
            apply.
          </p>
        )}
      </section>
    </div>
  );
}
