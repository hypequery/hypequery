import { DataTable } from "@/components/ui/data-table";
import type { DataTableColumnDef as ColumnDef } from "@/components/ui/data-table-features";
import type { PublishedSnapshot } from "@/lib/deployments/client/version-history";
import { shortId } from "@/lib/deployments/client/version-name";
import { diffContracts, type FieldChange } from "@/lib/semantic-draft/review/diff";
import { plural } from "@/lib/text/format";

const VALUE = "max-w-64 whitespace-pre-wrap break-words";

/** One changed item's properties, the older version against the newer. */
function fieldChangeColumns(before: string, after: string): ColumnDef<FieldChange>[] {
  return [
    {
      id: "property",
      header: "Property",
      cell: ({ row }) => row.original.field,
      meta: { rowHeader: true, className: "break-words" },
    },
    {
      id: "before",
      header: before,
      cell: ({ row }) => JSON.stringify(row.original.before) ?? "—",
      meta: { className: `${VALUE} text-destructive` },
    },
    {
      id: "after",
      header: after,
      cell: ({ row }) => JSON.stringify(row.original.after) ?? "—",
      meta: { className: `${VALUE} text-emerald-700 dark:text-emerald-300` },
    },
  ];
}

/** What changed in the model from one release to another, item by item. */
export function VersionChanges({ from, to }: { from: PublishedSnapshot; to: PublishedSnapshot }) {
  const diff = diffContracts(from.contract, to.contract);
  const before = shortId(from.version);
  const after = shortId(to.version);
  return (
    <section aria-label="Version changes" className="min-w-0 space-y-3 text-base">
      <p className="font-medium">
        {before} → {after}: {diff.summary.added} added, {diff.summary.modified} modified,{" "}
        {diff.summary.removed} removed
      </p>
      {diff.breaking ? (
        <p role="note" className="text-destructive">
          {plural(diff.summary.breaking, "breaking change")} may affect existing callers.
        </p>
      ) : null}
      {!diff.changes.length ? (
        <p>No semantic changes.</p>
      ) : (
        diff.changes.map((change) => (
          <article key={change.path} className="space-y-2 border-b border-border pb-3">
            <h3 className="break-words font-medium">
              {change.dataset} · {change.item} {change.name} · {change.change}
              {change.breaking ? " · Breaking" : ""}
            </h3>
            {change.reasons.map((reason) => (
              <p key={reason} className="text-destructive">
                {reason}
              </p>
            ))}
            {change.accessNotes.map((note) => (
              <p key={note} className="text-amber-700 dark:text-amber-300">
                {note}
              </p>
            ))}
            {change.fields.length ? (
              <DataTable
                columns={fieldChangeColumns(before, after)}
                data={change.fields}
                pageSize="all"
                getRowId={(field) => field.field}
                ariaLabel={`Changed properties of ${change.name}`}
                emptyMessage="No property changes."
              />
            ) : null}
          </article>
        ))
      )}
    </section>
  );
}
