"use client";

import { CopyableCodeBlock } from "@/components/ui/copyable-code-block";
import { useEffect, useState } from "react";
import Link from "next/link";
import { datasetAllowedFilters, type AnyContract } from "@/lib/contracts";
import { datasetFeatureLabels, datasetTimeSummary } from "@/lib/datasets/contract-features";
import { diffContracts, type FieldChange } from "@/lib/semantic-draft/review/diff";
import { Button } from "@/components/ui/button";
import { ErrorNotice } from "@/components/ui/error-notice";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { DataTable } from "@/components/ui/data-table";
import type { DataTableColumnDef as ColumnDef } from "@/components/ui/data-table-features";
import { getVersionJson, type PublishedVersion } from "@/lib/deployments/client/version-history";
import { releaseDateFormatter } from "@/lib/deployments/release-summary";

type Version = PublishedVersion;
type Snapshot = { version: Version; contract: AnyContract };

/** A release is named by its short hash; its `label` only addresses it in URLs. */
const shortId = (version: Version) => version.releaseIdentity.slice(0, 8);
const publishedOn = (version: Version) =>
  releaseDateFormatter.format(new Date(version.publishedAt));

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

export function PublishedVersionDetail({
  version,
  versions,
  currentVersion,
}: {
  version: Version;
  versions: Version[];
  currentVersion: string | null;
}) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [comparison, setComparison] = useState<Snapshot | null>(null);
  const [compareTo, setCompareTo] = useState(
    currentVersion !== version.label ? (currentVersion ?? "none") : "none",
  );
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [shown, setShown] = useState({ compareTo, retry });
  if (shown.compareTo !== compareTo || shown.retry !== retry) {
    setShown({ compareTo, retry });
    setSnapshot(null);
    setComparison(null);
    setError(null);
  }
  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      try {
        const [selected, compared] = await Promise.all([
          getVersionJson<Snapshot>(`/api/deployments/versions/${version.label}`, controller.signal),
          compareTo === "none"
            ? Promise.resolve(null)
            : getVersionJson<Snapshot>(`/api/deployments/versions/${compareTo}`, controller.signal),
        ]);
        if (!controller.signal.aborted) {
          setSnapshot(selected);
          setComparison(compared);
        }
      } catch (cause) {
        if (!controller.signal.aborted)
          setError(cause instanceof Error ? cause.message : "Could not load this version.");
      }
    };
    void load();
    return () => controller.abort();
  }, [version.label, compareTo, retry]);
  const diff =
    snapshot && comparison ? diffContracts(comparison.contract, snapshot.contract) : null;
  return (
    <div className="min-w-0 space-y-5">
      <nav aria-label="Breadcrumb" className="flex items-center gap-2 text-base text-text-dim">
        <Link href="/deployments?view=versions" className="hover:text-foreground">
          Releases
        </Link>
        <span aria-hidden="true">/</span>
        <span aria-current="page" className="font-mono text-foreground">
          {shortId(version)}
        </span>
      </nav>
      <header className="space-y-2">
        <h1 className="text-xl font-semibold">
          <span className="font-mono">{shortId(version)}</span>
          {currentVersion === version.label ? " · Live" : ""}
        </h1>
        <p className="text-base text-text-dim">
          Published {publishedOn(version)}. Read-only snapshot. To make it live again, use Make live
          on{" "}
          <Link href="/deployments" className="underline underline-offset-2 hover:text-foreground">
            Releases
          </Link>
          .
        </p>
      </header>
      <Button asChild size="sm" variant="outline" className="w-fit">
        <Link href={`/datasets?deployment=${encodeURIComponent(version.releaseIdentity)}`}>
          Open in Data Model
        </Link>
      </Button>
      <dl className="grid min-w-0 gap-2 text-base sm:grid-cols-2">
        <div>
          <dt className="text-text-dim">Source</dt>
          <dd>
            {version.source === "chat" ? (version.draftName ?? "Chat draft") : "Code deployment"}
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-text-dim">Release identity</dt>
          <dd className="break-all font-mono">{version.releaseIdentity}</dd>
        </div>
        {snapshot ? (
          <div>
            <dt className="text-text-dim">Deployment contract</dt>
            <dd>Version {snapshot.contract.version}</dd>
          </div>
        ) : null}
      </dl>
      <Select value={compareTo} onValueChange={setCompareTo}>
        <SelectTrigger aria-label="Compare from release">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="none">View snapshot only</SelectItem>
          {versions
            .filter((item) => item.label !== version.label)
            .map((item) => (
              <SelectItem key={item.label} value={item.label}>
                {shortId(item)} · {publishedOn(item)}
                {item.label === currentVersion ? " (Live)" : ""} → {shortId(version)}
              </SelectItem>
            ))}
          {currentVersion &&
          currentVersion !== version.label &&
          !versions.some((item) => item.label === currentVersion) ? (
            <SelectItem value={currentVersion}>Live → {shortId(version)}</SelectItem>
          ) : null}
        </SelectContent>
      </Select>
      {error ? (
        <ErrorNotice message={error} onRetry={() => setRetry((value) => value + 1)} />
      ) : !snapshot ? (
        <p role="status" className="text-base text-text-dim">
          Loading version…
        </p>
      ) : (
        <>
          {diff ? (
            <section aria-label="Version changes" className="min-w-0 space-y-3 text-base">
              <p className="font-medium">
                {shortId(comparison!.version)} → {shortId(version)}: {diff.summary.added} added,{" "}
                {diff.summary.modified} modified, {diff.summary.removed} removed
              </p>
              {diff.breaking ? (
                <p role="note" className="text-destructive">
                  {diff.summary.breaking} breaking changes may affect existing callers.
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
                        columns={fieldChangeColumns(shortId(comparison!.version), shortId(version))}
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
          ) : (
            <section aria-label="Version datasets" className="space-y-2 text-base">
              {snapshot.contract.datasets.length ? (
                snapshot.contract.datasets.map((dataset) => (
                  <div key={dataset.name} className="break-words border-b border-border py-2">
                    <p className="font-medium">{dataset.name}</p>
                    <p className="text-text-dim">
                      {[
                        `${dataset.dimensions.length} dimensions`,
                        `${dataset.measures.length} measures`,
                        `${datasetAllowedFilters(dataset).length} filters`,
                        `${dataset.relationships?.length ?? 0} relationships`,
                        ...datasetFeatureLabels(dataset),
                      ].join(" · ")}
                    </p>
                    {datasetTimeSummary(dataset) ? (
                      <p className="text-text-dim">{datasetTimeSummary(dataset)}</p>
                    ) : null}
                  </div>
                ))
              ) : (
                <p>No datasets.</p>
              )}
            </section>
          )}
          <details className="min-w-0 text-base">
            <summary className="cursor-pointer">Contract JSON · {shortId(version)}</summary>
            <CopyableCodeBlock
              label={`Contract · ${shortId(version)}`}
              code={JSON.stringify(snapshot.contract, null, 2)}
              language="json"
              className="mt-2"
              bodyClassName="max-h-80"
            />
          </details>
        </>
      )}
    </div>
  );
}
