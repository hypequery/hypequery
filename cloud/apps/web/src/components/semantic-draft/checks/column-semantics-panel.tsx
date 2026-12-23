"use client";
import { CopyableCodeBlock } from "@/components/ui/copyable-code-block";
import type { UnitBinding } from "@hypequery/onboard-engine/column-semantics";
import { useState } from "react";
import { tableSourceOf } from "@hypequery/onboard-engine/table-source";
import { datasetTables } from "@/lib/datasets/dataset-source";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { ErrorNotice } from "@/components/ui/error-notice";
import type { DraftWorkingCopy } from "@/components/semantic-draft/use-draft-working-copy";
import { draftFetch, errorOf } from "@/lib/semantic-draft/client/fetch";

export function ColumnSemanticsPanel({ model }: { model: DraftWorkingCopy }) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null);
  const [bindings, setBindings] = useState<UnitBinding[]>(
    () => model.state?.schema.columnSemantics?.unitBindings ?? [],
  );
  const state = model.state;
  if (!state) return null;
  const report = state.schema.columnSemantics;
  const tables = datasetTables(state.draft.datasets)
    .filter((name) => state.schema.tables.some((table) => table.name === name && table.supported))
    .slice(0, 20);
  const check = async () => {
    setBusy(true);
    setError(null);
    try {
      const response = await draftFetch(
        state.deploymentDraftId,
        "/api/semantic-draft/column-semantics",
        {
          method: "POST",
          json: {
            revision: state.revision,
            tables,
            unitBindings: bindings.filter((binding) =>
              state.draft.datasets.some(
                (dataset) =>
                  dataset.name === binding.dataset && tables.includes(tableSourceOf(dataset) ?? ""),
              ),
            ),
          },
        },
      );
      if (!response.ok)
        throw new Error(await errorOf(response, "Could not review column semantics."));
      await model.reload();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not review column semantics.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <section
      aria-label="Column meanings and value dictionaries"
      className="space-y-3 rounded-xl border border-border bg-card p-4 text-base"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">Column meanings and value dictionaries</h3>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!tables.length || model.busy || model.readOnly || busy}
          loading={busy}
          onClick={() => void check()}
        >
          Review columns
        </Button>
      </div>
      <p className="text-base text-muted-foreground">
        Possible roles come from metadata. Sampled counts and aggregates help review units and
        included statuses; they do not verify business meaning. Dictionaries with detected sensitive
        values are suppressed.
      </p>
      {datasetTables(state.draft.datasets).length > 20 ? (
        <p className="text-base text-muted-foreground">
          This review checks the first 20 supported sources. Additional sources remain unreviewed.
        </p>
      ) : null}
      {state.draft.datasets.flatMap((dataset) =>
        dataset.measures
          .filter((measure) => !("kind" in measure) && ["sum", "avg"].includes(measure.aggregation))
          .map((measure) => (
            <label key={`${dataset.name}.${measure.name}`} className="block text-base">
              {dataset.name}.{measure.name}: unit field (optional)
              <Select
                disabled={busy || model.busy || model.readOnly}
                value={
                  bindings.find(
                    (binding) =>
                      binding.dataset === dataset.name && binding.measure === measure.name,
                  )?.column ?? "__unspecified"
                }
                onValueChange={(value) =>
                  setBindings((current) => [
                    ...current.filter(
                      (binding) =>
                        binding.dataset !== dataset.name || binding.measure !== measure.name,
                    ),
                    ...(value !== "__unspecified"
                      ? [
                          {
                            dataset: String(dataset.name),
                            measure: String(measure.name),
                            column: value,
                          },
                        ]
                      : []),
                  ])
                }
              >
                <SelectTrigger aria-label={`Unit field for ${dataset.name}.${measure.name}`}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__unspecified">Unspecified · keep provisional</SelectItem>
                  {state.schema.tables
                    .find((table) => table.name === dataset.source)
                    ?.columns.filter((column) => column.supported)
                    .map((column) => (
                      <SelectItem key={column.name} value={column.name}>
                        {column.name}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
              <span className="mt-1 block text-muted-foreground">
                Bind only a field that expresses this measure&apos;s unit. The choice is recorded as
                a business decision.
              </span>
            </label>
          )),
      )}
      {error ? <ErrorNotice message={error} /> : null}
      {report ? (
        <>
          <p className="text-base text-muted-foreground">
            Checked at {report.checkedAt}. Values and proof stay in this signed-in review; they are
            not sent to the assistant.
          </p>
          <details>
            <summary className="cursor-pointer">Possible column roles</summary>
            <ul className="space-y-2">
              {report.roles.map((role) => (
                <li key={`${role.table}.${role.column}`}>
                  <code>
                    {role.table}.{role.column}
                  </code>
                  :{" "}
                  {role.candidates
                    .map((candidate) => candidate.role.replaceAll("-", " "))
                    .join(", ") || "Unknown"}
                  {role.ambiguous ? " · ambiguous; needs review" : ""}
                </li>
              ))}
            </ul>
            {report.unprofiledChecks ? (
              <p>{report.unprofiledChecks} checks were outside this review budget.</p>
            ) : null}
            {report.unprofiledColumns ? (
              <p>{report.unprofiledColumns} additional columns were outside this review budget.</p>
            ) : null}
          </details>
          <details>
            <summary className="cursor-pointer">How measures can be combined</summary>
            <ul>
              {report.additivity.map((item) => (
                <li key={`${item.dataset}.${item.measure}`}>
                  <code>
                    {item.dataset}.{item.measure}
                  </code>
                  : {item.kind.replaceAll("-", " ")} (
                  {item.basis === "aggregation"
                    ? "aggregation rule"
                    : item.basis === "sample"
                      ? "sampled rows"
                      : "metadata hint"}
                  ). {item.reason}
                </li>
              ))}
            </ul>
          </details>
          {report.observations.map((observation) => (
            <details key={observation.id} className="rounded-md border border-border p-2">
              <summary className="cursor-pointer">
                {observation.dataset ? `${observation.dataset}.${observation.measure} · ` : ""}
                {observation.table}.{observation.column || "units"} ·{" "}
                {observation.check === "M3"
                  ? "Unit review"
                  : observation.check === "M4"
                    ? "Status mix"
                    : observation.check === "T1"
                      ? "Currency per tenant"
                      : "Value dictionary"}{" "}
                ·{" "}
                {observation.status === "finding"
                  ? "Needs a definition"
                  : observation.status === "skipped"
                    ? "Not checked"
                    : "Observed sample"}
              </summary>
              <p className="my-2 text-base">{observation.reason}</p>
              {observation.scope ? (
                <p className="text-base text-muted-foreground">
                  Up to {observation.scope.maxRows} raw rows
                  {observation.scope.partitionId
                    ? ` in partition ${observation.scope.partitionId}`
                    : ""}
                  ; {observation.sampledRows} rows observed.{" "}
                  {observation.truncated
                    ? "Only the most frequent values are shown."
                    : "Counts apply to this sample only."}
                </p>
              ) : null}
              <ul className="my-2 space-y-1 text-base">
                {observation.groups.map((group) => (
                  <li key={JSON.stringify(group.value)}>
                    <code>{group.value ?? "NULL"}</code>: {group.rows} rows (
                    {group.rowSharePercent.toFixed(2)}%)
                    {observation.check !== "dictionary"
                      ? ` · ${group.populatedRows} populated values · measure within this group: ${group.aggregate}`
                      : ""}
                  </li>
                ))}
              </ul>
              {observation.variants.length ? (
                <p className="text-base">
                  Possible spelling variants:{" "}
                  {observation.variants.map((group) => group.join(" / ")).join("; ")}. Review before
                  choosing a normalization; the model is unchanged.
                </p>
              ) : null}
              {observation.enumLabels ? (
                <p className="text-base">
                  Declared Enum codes:{" "}
                  {Object.entries(observation.enumLabels)
                    .map(([code, label]) => `${code} = ${label}`)
                    .join(", ")}
                  .
                </p>
              ) : null}
              {observation.proof ? (
                <details>
                  <summary className="cursor-pointer text-base">Show query proof</summary>
                  <CopyableCodeBlock
                    label="Query"
                    code={observation.proof.sql}
                    language="sql"
                    className="mt-2"
                  />
                </details>
              ) : null}
            </details>
          ))}
        </>
      ) : null}
    </section>
  );
}
