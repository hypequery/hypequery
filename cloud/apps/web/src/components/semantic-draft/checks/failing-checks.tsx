import { RiCloseCircleLine as CircleX } from "@remixicon/react";
import type { GateResult } from "@/lib/semantic-draft/checks/gate-types";
import { GateIssues } from "./gate-issues";
import { MeasureCheckResults } from "./measure-check-results";
import type { DraftWorkingCopy } from "../use-draft-working-copy";

export const GATE_LABELS: Record<string, string> = {
  protocol: "Valid data model",
  schema: "Matches your tables and columns",
  copy: "Every item has a label and description",
  execution: "Test queries run against ClickHouse",
  discovery: "AI agents can list every dataset",
};

/** The checks failing on this draft: the last full run, or the static ones before any run. */
export function failingGates(model: Pick<DraftWorkingCopy, "checked" | "state">) {
  return (model.checked?.gates ?? model.state?.gates ?? []).filter((gate) => !gate.ok);
}

/** The checks that fail, each with what it found: the chat's card and the header share it. */
export function FailingChecksList({
  gates,
  contract,
}: {
  gates: readonly GateResult[];
  contract: unknown;
}) {
  return (
    <ul className="space-y-1">
      {gates.map((gate) => (
        <li key={gate.gate}>
          <span className="flex items-center gap-2">
            <CircleX aria-hidden className="size-4 shrink-0 text-destructive" />
            {GATE_LABELS[gate.gate] ?? gate.gate}
          </span>
          <GateIssues issues={gate.issues} contract={contract} />
          {gate.measureChecks ? <MeasureCheckResults checks={gate.measureChecks} /> : null}
        </li>
      ))}
    </ul>
  );
}
