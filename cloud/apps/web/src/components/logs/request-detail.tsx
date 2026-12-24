"use client";

import { CopyableCodeBlock } from "@/components/ui/copyable-code-block";
import type { ReactNode } from "react";
import Link from "next/link";
import { RiCloseLine as X } from "@remixicon/react";
import { IconButton } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { endUserDisplayName, type RequestLogEntry, tenantLabel } from "@/lib/request-logs/model";
import {
  CALLER_RESPONSES,
  refusalDocsUrl,
  refusalReasonFor,
} from "@/lib/request-logs/access-refusals";
import { failureExplanation } from "@/lib/request-logs/failure-explanations";
import { cn } from "@/lib/utils";
import {
  cacheLabel,
  detailDateFormatter,
  formatBytes,
  formatDuration,
  formatRequestBody,
} from "./request-log-format";

/**
 * What one logged request says about the answer it produced: who
 * asked, for which customer, against which release, with what
 * query, how long it took and how many rows came back. The semantic query is
 * shown only to viewers who may see request bodies.
 */
export function RequestDetailFields({
  entry,
  canViewRequestBodies,
}: {
  entry: RequestLogEntry;
  canViewRequestBodies: boolean;
}) {
  const refusal = refusalReasonFor(entry.failureCode);
  // Every other failure says what went wrong, not just its slug.
  const failure = refusal ? null : failureExplanation(entry.failureCode, entry.outcomeCategory);
  const fields = [
    ["Started", detailDateFormatter.format(new Date(entry.startedAt))],
    ["Trace ID", entry.traceId ?? "Unavailable"],
    [
      "Completed",
      entry.completedAt ? detailDateFormatter.format(new Date(entry.completedAt)) : "—",
    ],
    ["Transport", entry.transport.toUpperCase()],
    ["Served by", entry.draftId ? `Draft ${entry.draftId}` : "Published"],
    ["Operation", entry.operation],
    ["Dataset", entry.datasetName ?? "Unknown"],
    ["Method", entry.method],
    ["Path", entry.path],
    ["Status", String(entry.status)],
    ["Outcome", entry.outcomeCategory ?? "Unknown"],
    ["Failure code", entry.failureCode ?? "None"],
    ...(entry.failureDetail?.path ? [["Failed at", entry.failureDetail.path] as const] : []),
    ...(entry.failureDetail?.fields?.length
      ? [["Refused fields", entry.failureDetail.fields.join(", ")] as const]
      : []),
    ["Duration", formatDuration(entry.durationMs)],
    ["Response size", formatBytes(entry.responseBytes)],
    ["Response rows", entry.responseRows?.toLocaleString() ?? "Unknown"],
    ["Cache", cacheLabel(entry.cacheStatus)],
    ["Source", entry.actorLabel],
    ...(entry.origin?.kind === "dashboard-tile"
      ? [
          [
            "Dashboard",
            <Link
              key="dashboard"
              href={`/dashboards/${encodeURIComponent(entry.origin.dashboardId)}`}
              className="underline underline-offset-2"
            >
              Open the dashboard (tile {entry.origin.tileId})
            </Link>,
          ] as const,
        ]
      : []),
    ["End user", entry.endUser ? endUserDisplayName(entry.endUser) : "None"],
    ["End user pseudonym", entry.endUser?.subjectHash ?? "None"],
    ["Tenant", entry.tenantId ? tenantLabel(entry.tenantId) : "None"],
    ["Activation revision", entry.activationRevision ?? "Unknown"],
    [
      "Release",
      entry.releaseIdentity ? (
        <Link
          href={`/datasets?deployment=${encodeURIComponent(entry.releaseIdentity)}`}
          className="font-mono underline underline-offset-2"
        >
          {entry.releaseIdentity}
        </Link>
      ) : (
        "Unknown"
      ),
    ],
  ] as const satisfies readonly (readonly [string, ReactNode])[];

  return (
    <>
      {refusal ? (
        <section
          className="mt-5 rounded-md border border-border bg-background px-3.5 py-3 text-base leading-5"
          aria-labelledby="refusal-heading"
        >
          <h3 id="refusal-heading" className="font-medium text-foreground">
            {refusal.title}
          </h3>
          <p className="mt-1 text-muted-foreground">{refusal.explanation}</p>
          <p className="mt-2 text-foreground">
            <span className="font-medium">Fix: </span>
            {refusal.fix}
          </p>
          <p className="mt-2 text-muted-foreground">
            The caller saw {CALLER_RESPONSES[refusal.callerResponse]}. Only your organisation sees
            this reason.
          </p>
          <a
            href={refusalDocsUrl(refusal.code)}
            target="_blank"
            rel="noreferrer"
            className="mt-2 inline-block font-mono text-foreground underline-offset-2 hover:underline"
          >
            {refusal.code}
          </a>
        </section>
      ) : null}

      {failure ? (
        <section
          className="mt-5 rounded-md border border-border bg-background px-3.5 py-3 text-base leading-5"
          aria-labelledby="failure-heading"
        >
          <h3 id="failure-heading" className="font-medium text-foreground">
            {failure.title}
          </h3>
          <p className="mt-1 text-muted-foreground">{failure.explanation}</p>
          <p className="mt-2 text-foreground">
            <span className="font-medium">Fix: </span>
            {failure.fix}
          </p>
          {entry.failureCode ? (
            <p className="mt-2 font-mono text-muted-foreground">{entry.failureCode}</p>
          ) : null}
        </section>
      ) : null}

      <dl className="mt-5 divide-y divide-border border-y border-border">
        {fields.map(([label, value]) => (
          <div key={label} className="grid grid-cols-[7rem_minmax(0,1fr)] gap-3 py-3 text-base">
            <dt className="text-muted-foreground">{label}</dt>
            <dd
              className={cn(
                "min-w-0 break-words text-foreground",
                label === "Path" && "font-mono text-base",
              )}
            >
              {value}
            </dd>
          </div>
        ))}
      </dl>

      {canViewRequestBodies ? (
        <section className="mt-5" aria-labelledby="request-body-heading">
          <h3 id="request-body-heading" className="text-lg font-semibold text-foreground">
            Semantic query
          </h3>
          <CopyableCodeBlock
            code={formatRequestBody(entry.requestBody)}
            className="mt-2"
            bodyClassName="max-h-80"
          />
        </section>
      ) : null}

      <div className="mt-5 rounded-md bg-muted px-3.5 py-3 text-base leading-5 text-muted-foreground">
        Validated semantic queries are kept for seven days. Response bodies, credentials, and URL
        query parameters are not retained.
      </div>
    </>
  );
}

export function RequestDetail({
  entry,
  canViewRequestBodies,
  onClose,
}: {
  entry: RequestLogEntry;
  canViewRequestBodies: boolean;
  onClose: () => void;
}) {
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <SheetContent hideClose aria-describedby={`request-description-${entry.requestId}`}>
        <div className="flex h-12 shrink-0 items-center justify-between border-b border-border px-4">
          <SheetHeader className="min-w-0 space-y-0">
            <SheetTitle>Request details</SheetTitle>
            <SheetDescription
              id={`request-description-${entry.requestId}`}
              className="mt-0.5 truncate font-mono text-base text-muted-foreground"
            >
              {entry.requestId}
            </SheetDescription>
          </SheetHeader>
          <SheetClose asChild>
            <IconButton
              type="button"
              variant="ghost"
              tooltip="Close request details"
              aria-label="Close request details"
              className="size-8 text-muted-foreground"
            >
              <X className="size-3.5" />
            </IconButton>
          </SheetClose>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          <div className="flex items-center justify-between rounded-md border border-border bg-background px-3 py-2.5">
            <code className="min-w-0 truncate font-mono text-base text-muted-foreground">
              {entry.requestId}
            </code>
            <CopyButton value={entry.requestId} label="Copy request ID" iconOnly />
          </div>

          <RequestDetailFields entry={entry} canViewRequestBodies={canViewRequestBodies} />
        </div>
      </SheetContent>
    </Sheet>
  );
}
