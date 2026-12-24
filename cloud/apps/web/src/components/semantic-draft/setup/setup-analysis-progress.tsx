"use client";
import { TurnReply, TurnSteps } from "@hypequery/embed/internal/ui";
import { StepsDisclosure } from "@/components/assistant/steps-disclosure";
import { isFinishedCell } from "@/lib/semantic-draft/runs/status";
import type { Run, RunCell } from "./use-setup-analysis";

/** What each analysis job does, in the user's terms; model-level checks wait for a draft. */
function cellLabel(cell: RunCell, done: boolean): string | null {
  switch (cell.check) {
    case "grain":
      return `${done ? "Checked" : "Checking"} ${cell.table} for repeated and deleted records`;
    case "semantics":
      return `${done ? "Worked out" : "Working out"} what the columns in ${cell.table} mean`;
    case "joins":
      return done ? "Looked for how the tables join" : "Looking for how the tables join";
    case "history":
      // Skipped when turned off in Settings or when the connection can't read query_log.
      return !done
        ? "Reading the shape of recent queries"
        : cell.status === "skipped"
          ? "Recent queries weren't available"
          : "Read the shape of recent queries";
    default:
      return null;
  }
}

/**
 * The analysis as one line while it works, with every finished step behind a
 * disclosure, and the findings the draft will account for once it's done.
 */
export function SetupAnalysisProgress({
  run,
  tableCount,
  analysed,
  findings,
}: {
  run: Run;
  tableCount: number;
  analysed: boolean;
  findings: readonly string[];
}) {
  const analysing = run.status !== "completed" && run.status !== "cancelled";
  const cells = run.cells.flatMap((cell) => {
    const done = isFinishedCell(cell.status);
    const label = cellLabel(cell, done);
    return label ? [{ cell, done, label }] : [];
  });
  const current = cells.find((item) => !item.done);
  const finished = cells.filter((item) => item.done);
  return (
    <TurnReply working={analysing}>
      <TurnSteps
        steps={[
          {
            label: `${analysing ? "Analysing" : "Analysed"} ${tableCount} table${tableCount === 1 ? "" : "s"}`,
            ok: true,
          },
        ]}
        activity={
          analysing
            ? `${current?.label ?? "Starting the analysis"} (${finished.length} of ${cells.length} done)`
            : null
        }
      />
      {finished.length ? (
        <StepsDisclosure
          summary={`Show all ${finished.length} steps`}
          steps={finished.map((item) => ({
            label: item.label,
            ok: !(item.cell.check === "history" && item.cell.status === "skipped"),
          }))}
        />
      ) : null}
      {run.status === "cancelled" ? (
        <p className="text-base text-muted-foreground">The analysis was stopped.</p>
      ) : findings.length && analysed ? (
        <StepsDisclosure
          summary={`I'll account for ${findings.length} thing${findings.length === 1 ? "" : "s"} I found when drafting`}
          steps={findings.map((label) => ({ label, ok: true }))}
        />
      ) : null}
    </TurnReply>
  );
}
