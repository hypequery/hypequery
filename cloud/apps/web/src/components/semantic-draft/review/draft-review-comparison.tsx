"use client";

import { useMemo, useState, type ReactNode } from "react";
import type { ProtocolExpression } from "@hypequery/protocol";
import { DatasetContents } from "../editor/dataset-contents";
import { formatExpression } from "@/lib/datasets/format";
import { DataTable } from "@/components/ui/data-table";
import type { DataTableColumnDef as ColumnDef } from "@/components/ui/data-table-features";
import { Callout } from "@/components/ui/callout";
import { Button } from "@/components/ui/button";
import { DATASET_PAGE_PADDING_X } from "@/components/datasets/data-model-layout";
import { cn } from "@/lib/utils";
import type { DraftReview } from "@/lib/deployments/draft-review";
import type { ItemChange } from "@/lib/semantic-draft/review/diff";
import { comparisonRows } from "@/lib/semantic-draft/review/review-comparison";
import { CHANGE_STYLES } from "./review-change-styles";
import { useSearchParams } from "next/navigation";
import { ReviewDocumentDetail, overallChange, reviewDocuments } from "./draft-review-documents";

const styles = CHANGE_STYLES;
const identity = (change: ItemChange) =>
  JSON.stringify([change.dataset, change.item, change.name, change.change]);
const displayValue = (input: unknown, field: string) =>
  field === "expression" && input && typeof input === "object" && "kind" in input
    ? formatExpression(input as ProtocolExpression)
    : input === undefined
      ? "—"
      : typeof input === "string"
        ? input
        : JSON.stringify(input, null, 2);

export function ReviewPropertyTable({
  review,
  change,
}: {
  review: DraftReview;
  change: ItemChange;
}) {
  const columns = useMemo(() => propertyColumns(review.name), [review.name]);
  return (
    <DataTable
      columns={columns}
      data={comparisonRows(review.before, review.after, change)}
      pageSize="all"
      getRowId={(row) => row.field}
      ariaLabel={`Properties of ${change.dataset}.${change.name}`}
      emptyMessage="No properties."
      className="[&_table]:table-fixed"
    />
  );
}

type PropertyRow = ReturnType<typeof comparisonRows>[number];

const sideTone = (row: PropertyRow, side: "before" | "after") =>
  row.changed && row[side] !== undefined
    ? side === "before"
      ? "bg-destructive/10 text-destructive"
      : "bg-success/10 text-emerald-800 dark:text-emerald-300"
    : "text-muted-foreground";

function sideColumn(side: "before" | "after", header: ReactNode): ColumnDef<PropertyRow> {
  return {
    id: side,
    header: () => header,
    cell: ({ row: { original: row } }) => (
      <pre
        className={`whitespace-pre-wrap break-words font-mono text-base ${row.changed && side === "before" && row.before !== undefined ? "line-through decoration-destructive/50" : ""}`}
      >
        {displayValue(row[side], row.field)}
      </pre>
    ),
    meta: {
      className: "align-top",
      headerClassName: "w-[36%]",
      cellClassName: (row) => sideTone(row, side),
    },
  };
}

/** A changed item's properties, Production against the draft. */
const propertyColumns = (draft: string): ColumnDef<PropertyRow>[] => [
  {
    id: "property",
    header: "Property",
    cell: ({ row }) => row.original.field,
    meta: { rowHeader: true, className: "break-words align-top", headerClassName: "w-[28%]" },
  },
  sideColumn("before", "Production"),
  sideColumn(
    "after",
    <>
      Draft <span className="break-words">{draft}</span>
    </>,
  ),
];

export function DraftReviewComparison({ review }: { review: DraftReview }) {
  // A document's entry is `doc:<id>`, and `?doc=<id>` opens it directly.
  const linkedDocument = useSearchParams()?.get("doc");
  const [selection, setSelection] = useState<string | null>(
    linkedDocument ? `doc:${linkedDocument}` : null,
  );
  const [filter, setFilter] = useState<ItemChange["change"] | "breaking" | null>(null);
  const changes = review.diff.changes.filter(
    (change) => !filter || (filter === "breaking" ? change.breaking : change.change === filter),
  );
  const documents = reviewDocuments(
    (review.documents?.changes ?? []).filter((change) => !filter || change.change === filter),
  );
  const linked = documents.find((entry) => `doc:${entry.id}` === selection);
  const selected = linked
    ? undefined
    : (changes.find((change) => identity(change) === selection) ?? changes[0]);
  const selectedDocument = linked ?? (selected ? undefined : documents[0]);
  const select = (key: string, document?: string) => {
    setSelection(key);
    const params = new URLSearchParams(window.location.search);
    if (document) params.set("doc", document);
    else params.delete("doc");
    window.history.replaceState(null, "", `?${params.toString()}`);
  };
  // A new dataset is reviewed field by field; there's nothing in Production to compare.
  const added = review.after.datasets.find((item) => item.name === selected?.dataset);
  const groups = new Map<string, ItemChange[]>();
  for (const change of changes)
    groups.set(change.dataset, [...(groups.get(change.dataset) ?? []), change]);
  return (
    <div>
      <div
        className={cn(
          "flex flex-wrap items-center gap-2 border-b border-border pt-2 pb-4",
          DATASET_PAGE_PADDING_X,
        )}
        aria-label="Change summary"
      >
        {(["added", "modified", "removed"] as const).map((kind) => (
          <Button
            key={kind}
            type="button"
            variant="ghost"
            size="sm"
            aria-label={`Filter ${kind} changes`}
            aria-pressed={filter === kind}
            aria-controls="review-changes"
            onClick={() => setFilter((current) => (current === kind ? null : kind))}
            className={`h-auto gap-1.5 rounded-full px-3 py-1 text-base ${styles[kind].tone} ${filter === kind ? "ring-2 ring-foreground/40" : ""}`}
          >
            <span className="font-mono font-semibold">
              {styles[kind].symbol}
              {review.diff.summary[kind] + (review.documents?.summary[kind] ?? 0)}
            </span>{" "}
            {kind}
          </Button>
        ))}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label="Filter breaking changes"
          aria-pressed={filter === "breaking"}
          aria-controls="review-changes"
          onClick={() => setFilter((current) => (current === "breaking" ? null : "breaking"))}
          className={`h-auto rounded-full border border-destructive/30 px-3 py-1 text-base text-destructive ${filter === "breaking" ? "ring-2 ring-destructive/50" : ""}`}
        >
          {review.diff.summary.breaking} breaking
        </Button>
        {filter ? (
          <Button
            type="button"
            variant="link"
            size="sm"
            className="h-auto px-1 py-1 text-base"
            onClick={() => setFilter(null)}
          >
            Show all changes
          </Button>
        ) : null}
      </div>
      <div id="review-changes">
        {selected || selectedDocument ? (
          <div className="grid min-w-0 lg:grid-cols-[280px_minmax(0,1fr)]">
            <aside
              aria-label="Changes by dataset"
              className="max-h-64 overflow-y-auto border-b border-border p-2 lg:max-h-none lg:overflow-visible lg:border-r lg:border-b-0"
            >
              {[...groups].map(([dataset, items]) => (
                <div key={dataset} className="mb-3">
                  <h2 className="flex items-center gap-2 px-3 py-3 text-base text-muted-foreground">
                    <code className="break-all font-semibold text-foreground">{dataset}</code>
                    <span>
                      · {items.length} {items.length === 1 ? "change" : "changes"}
                    </span>
                  </h2>
                  {items.map((change) => (
                    <Button
                      key={identity(change)}
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-pressed={
                        selected !== undefined && identity(selected) === identity(change)
                      }
                      aria-controls="review-change-detail"
                      onClick={() => select(identity(change))}
                      className={`mb-1 h-auto min-h-12 w-full justify-start gap-2.5 rounded-lg px-3 py-2 text-left whitespace-normal ${selected !== undefined && identity(selected) === identity(change) ? "bg-accent-soft" : ""}`}
                    >
                      <span
                        aria-label={change.change}
                        className={`flex size-6 shrink-0 items-center justify-center rounded-md font-mono text-base ${styles[change.change].tone}`}
                      >
                        {styles[change.change].symbol}
                      </span>
                      <span className="min-w-0 flex-1">
                        <code className="block break-all text-base">{change.name}</code>
                        <span className="text-xs font-normal text-muted-foreground">
                          {change.item}
                        </span>
                      </span>
                      {change.breaking ? (
                        <span className="rounded bg-destructive px-1.5 py-0.5 text-xs text-destructive-foreground">
                          BREAKING
                        </span>
                      ) : null}
                      {change.widensAccess ? (
                        <span className="text-xs text-amber-800 dark:text-amber-300">
                          Access widens
                        </span>
                      ) : null}
                    </Button>
                  ))}
                </div>
              ))}
              {documents.length ? (
                <div className="mb-3">
                  <h2 className="flex items-center gap-2 px-3 py-3 text-base text-muted-foreground">
                    <span className="font-semibold text-foreground">Documents</span>
                  </h2>
                  {documents.map((entry) => {
                    const change = overallChange(entry.changes);
                    const pressed = selectedDocument?.id === entry.id;
                    return (
                      <Button
                        key={entry.id}
                        type="button"
                        variant="ghost"
                        size="sm"
                        aria-pressed={pressed}
                        aria-controls="review-change-detail"
                        onClick={() => select(`doc:${entry.id}`, entry.id)}
                        className={`mb-1 h-auto min-h-12 w-full justify-start gap-2.5 rounded-lg px-3 py-2 text-left whitespace-normal ${pressed ? "bg-accent-soft" : ""}`}
                      >
                        <span
                          aria-label={change}
                          className={`flex size-6 shrink-0 items-center justify-center rounded-md font-mono text-base ${styles[change].tone}`}
                        >
                          {styles[change].symbol}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block text-base">{entry.label}</span>
                          <span className="text-xs font-normal text-muted-foreground">
                            {entry.changes.length}{" "}
                            {entry.changes.length === 1 ? "change" : "changes"}
                          </span>
                        </span>
                      </Button>
                    );
                  })}
                </div>
              ) : null}
            </aside>
            <section
              id="review-change-detail"
              aria-label="Selected change"
              className="min-w-0 space-y-2.5 p-3"
            >
              {selectedDocument ? (
                <ReviewDocumentDetail entry={selectedDocument} />
              ) : selected ? (
                <>
                  <div className="flex flex-wrap items-center gap-2.5">
                    <span
                      aria-label={selected.change}
                      className={`rounded-md px-2 py-1 font-mono ${styles[selected.change].tone}`}
                    >
                      {styles[selected.change].symbol}
                    </span>
                    <h2 className="min-w-0 break-all font-mono text-lg font-semibold">
                      {selected.dataset}
                      {selected.item === "dataset" ? "" : `.${selected.name}`}
                    </h2>
                    <span className="text-base text-muted-foreground">
                      {selected.item} · {selected.change}
                    </span>
                  </div>
                  {selected.accessNotes.length ? (
                    <Callout variant="warning">
                      <span className="font-medium">Access widens. </span>
                      {selected.accessNotes.join(" ")}
                    </Callout>
                  ) : null}
                  {selected.item === "dataset" && selected.change === "added" && added ? (
                    <DatasetContents dataset={added} held={review.heldMeasures} />
                  ) : (
                    <ReviewPropertyTable review={review} change={selected} />
                  )}
                </>
              ) : null}
            </section>
          </div>
        ) : (
          <p role="status" className="p-6 text-base text-muted-foreground">
            {filter ? `No ${filter} changes.` : "No semantic changes from Production."}
          </p>
        )}
      </div>
    </div>
  );
}
