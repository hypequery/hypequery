"use client";

import Link from "next/link";
import { DraftDataReplay } from "./draft-data-replay";
import { DataTable } from "@/components/ui/data-table";
import type { DataTableColumnDef as ColumnDef } from "@/components/ui/data-table-features";
import type { DraftConsumerImpact } from "@/lib/deployments/impact/draft-impact";

type FieldUsage = DraftConsumerImpact["fields"][number];
type CallerUsage = DraftConsumerImpact["callers"][number];

const PHONE_HIDDEN = "hidden sm:table-cell";
const lastSeen = (value: string) => new Date(value).toLocaleString("en-GB", { timeZone: "UTC" });
const transports = (caller: CallerUsage) =>
  caller.transports.map((transport) => transport.toUpperCase()).join(", ");
const change = (field: FieldUsage) => `${field.change}${field.breaking ? " · breaking" : ""}`;

const fieldColumns: ColumnDef<FieldUsage>[] = [
  {
    id: "item",
    header: "Item",
    cell: ({ row: { original: field } }) => (
      <>
        <span className="break-all font-mono">{field.label}</span>
        <span className="ml-2 text-muted-foreground">{field.item}</span>
        {/* Phone width keeps one column; the rest read under the item. */}
        <span className="block text-muted-foreground sm:hidden">
          {change(field)} · {field.requests.toLocaleString()} requests ·{" "}
          {field.callers.toLocaleString()} callers
        </span>
      </>
    ),
  },
  {
    id: "change",
    header: "Change",
    cell: ({ row }) => change(row.original),
    meta: { className: PHONE_HIDDEN },
  },
  {
    id: "requests",
    header: "Requests",
    cell: ({ row }) => row.original.requests.toLocaleString(),
    meta: { className: `${PHONE_HIDDEN} tabular-nums` },
  },
  {
    id: "callers",
    header: "Callers",
    cell: ({ row }) => row.original.callers.toLocaleString(),
    meta: { className: `${PHONE_HIDDEN} tabular-nums` },
  },
];

const callerColumns: ColumnDef<CallerUsage>[] = [
  {
    id: "caller",
    header: "Caller",
    cell: ({ row: { original: caller } }) => (
      <>
        {caller.label}
        <span className="block text-muted-foreground sm:hidden">
          {transports(caller)} · {caller.requests.toLocaleString()} requests · Last seen{" "}
          {lastSeen(caller.lastSeenAt)} UTC
        </span>
      </>
    ),
  },
  {
    id: "transport",
    header: "Transport",
    cell: ({ row }) => transports(row.original),
    meta: { className: PHONE_HIDDEN },
  },
  {
    id: "requests",
    header: "Requests",
    cell: ({ row }) => row.original.requests.toLocaleString(),
    meta: { className: `${PHONE_HIDDEN} tabular-nums` },
  },
  {
    id: "fields",
    header: "Changed items used",
    cell: ({ row }) => row.original.fields.join(", "),
    meta: { className: "max-w-md whitespace-normal break-words font-mono" },
  },
  {
    id: "lastSeen",
    header: "Last seen (UTC)",
    cell: ({ row }) => lastSeen(row.original.lastSeenAt),
    meta: { className: PHONE_HIDDEN },
  },
];

/** Aggregate history only: query bodies, literal values and credentials are never rendered. */
export function ConsumerImpactReport({ impact }: { impact: DraftConsumerImpact }) {
  return (
    <section className="space-y-3" aria-labelledby="consumer-impact-title">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 id="consumer-impact-title" className="text-lg font-medium">
            Who&apos;s affected
          </h2>
          <p className="mt-1 text-base text-muted-foreground">
            {impact.requests.toLocaleString()} requests from{" "}
            {impact.callers.length.toLocaleString()}{" "}
            {impact.callers.length === 1 ? "caller" : "callers"} used changed items in the last 7
            days.
          </p>
        </div>
        <Link
          href={`/logs?draft=${encodeURIComponent(impact.draftId)}`}
          className="text-base text-muted-foreground hover:underline"
        >
          View logs
        </Link>
      </div>
      <p className="text-base text-muted-foreground">
        Recorded usage may be incomplete; it does not predict which requests will fail.
      </p>
      <details className="group">
        <summary className="cursor-pointer text-base font-medium">View usage details</summary>
        <div className="mt-3 space-y-4">
          <p className="text-base text-muted-foreground">
            Comparing the{" "}
            {impact.model === "saved" ? "saved staging model" : "unsaved working copy"} with
            Published. {new Date(impact.since).toLocaleDateString("en-GB", { timeZone: "UTC" })}–
            {new Date(impact.until).toLocaleDateString("en-GB", { timeZone: "UTC" })} (UTC).
          </p>
          {impact.truncated ? (
            <p
              role="alert"
              className="rounded-md border border-amber-500/40 bg-amber-500/5 p-3 text-base"
            >
              Only the 2,000 most recent query shapes were checked. Counts are lower bounds; older
              callers and field usage may be missing.
            </p>
          ) : null}
          {impact.unknownRequests > 0 ? (
            <p role="status" className="text-base text-muted-foreground">
              {impact.unknownRequests.toLocaleString()} recorded requests had no retained semantic
              query. Their field usage is unknown; dataset-level usage can still be counted.
            </p>
          ) : null}
          <section aria-labelledby="changed-item-usage-title" className="space-y-2">
            <h2 id="changed-item-usage-title" className="text-lg font-medium">
              Usage by changed item
            </h2>
            {impact.fields.length ? (
              <DataTable
                columns={fieldColumns}
                data={impact.fields}
                getRowId={(field) => field.id}
                ariaLabel="Usage by changed item"
                emptyMessage="No changed items."
              />
            ) : (
              <p className="text-base text-muted-foreground">
                No existing Published items were modified or removed. Added items have no prior
                Published usage.
              </p>
            )}
          </section>
          <section aria-labelledby="affected-callers-title" className="space-y-2">
            <h2 id="affected-callers-title" className="text-lg font-medium">
              Callers using changed items
            </h2>
            {impact.callers.length ? (
              <DataTable
                columns={callerColumns}
                data={impact.callers}
                getRowId={(caller) => `${caller.actorKind}:${caller.actorId}`}
                ariaLabel="Callers using changed items"
                emptyMessage="No callers."
              />
            ) : (
              <p className="text-base text-muted-foreground">
                No recorded caller matched these changed items in the checked history.
              </p>
            )}
          </section>
          <p className="text-base leading-5 text-muted-foreground">
            Counts show recorded use, including declared derived-measure dependencies, rather than a
            prediction that a request will fail. Each request counts once in the total and once per
            matching item, so item counts can overlap. API keys and MCP credentials are grouped by
            recorded caller identity; dashboard REST traffic is excluded. The seven-day history is
            best-effort, and missing requests are not proof of no impact.
          </p>
        </div>
      </details>
      <details>
        <summary className="cursor-pointer text-base font-medium">Compare results</summary>
        <div className="mt-3">
          <DraftDataReplay
            key={`${impact.draftId}:${impact.publishedRevision}:${impact.releaseIdentity}`}
            draftId={impact.draftId}
            publishedRevision={impact.publishedRevision}
            releaseIdentity={impact.releaseIdentity}
          />
        </div>
      </details>
    </section>
  );
}
