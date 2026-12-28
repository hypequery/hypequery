"use client";

import Link from "next/link";
import { CopyableCodeBlock } from "@/components/ui/copyable-code-block";
import {
  CALLER_RESPONSES,
  refusalDocsUrl,
  refusalReasonFor,
} from "@/lib/request-logs/access-refusals";
import { failureExplanation } from "@/lib/request-logs/failure-explanations";
import { endUserDisplayName, tenantLabel, type RequestLogEntry } from "@/lib/request-logs/model";
import { plural } from "@/lib/text/format";
import {
  LogDetailFields,
  LogDetailNote,
  LogDetailReason,
  LogDetailSheet,
  type LogDetailField,
} from "./log-detail";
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
export function RequestDetail({
  entry,
  retentionDays,
  canViewRequestBodies,
  onClose,
}: {
  entry: RequestLogEntry;
  /** How long the organisation keeps request logs. */
  retentionDays: number;
  canViewRequestBodies: boolean;
  onClose: () => void;
}) {
  const refusal = refusalReasonFor(entry.failureCode);
  // Every other failure says what went wrong, not just its slug.
  const failure = refusal ? null : failureExplanation(entry.failureCode, entry.outcomeCategory);
  const fields: LogDetailField[] = [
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
    ["Path", entry.path, "mono"],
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
  ];

  return (
    <LogDetailSheet
      title="Request details"
      closeLabel="Close request details"
      requestId={entry.requestId}
      onClose={onClose}
    >
      {refusal ? (
        <LogDetailReason id="refusal-heading" reason={refusal}>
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
        </LogDetailReason>
      ) : null}
      {failure ? (
        <LogDetailReason id="failure-heading" reason={failure}>
          {entry.failureCode ? (
            <p className="mt-2 font-mono text-muted-foreground">{entry.failureCode}</p>
          ) : null}
        </LogDetailReason>
      ) : null}
      <LogDetailFields fields={fields} />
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

      <LogDetailNote>
        Validated semantic queries are kept for {plural(retentionDays, "day")}. Response bodies,
        credentials, and URL query parameters are not retained.
      </LogDetailNote>
    </LogDetailSheet>
  );
}
