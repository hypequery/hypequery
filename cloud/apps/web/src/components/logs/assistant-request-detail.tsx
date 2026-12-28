"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { requestJson } from "@/lib/client/fetch";
import { traceHref } from "@/lib/dashboards/routes";
import type { AssistantLogEntry } from "@/lib/request-logs/assistant-model";
import { tenantLabel } from "@/lib/request-logs/model";
import { requestLogHref } from "@/lib/request-logs/request-id";
import { plural } from "@/lib/text/format";
import { ASSISTANT_OUTCOME_LABELS, ASSISTANT_SURFACE_LABELS } from "./assistant-log-columns";
import { LogDetailFields, LogDetailNote, LogDetailSheet, type LogDetailField } from "./log-detail";
import { detailDateFormatter, formatDuration } from "./request-log-format";

/**
 * "Open trace" while the turn's record exists. Logs keep no content,
 * so the trace comes from the record, which only the chat's own member reads:
 * for anyone else, and once the thread is gone, nothing shows.
 */
function OpenTrace({ requestId }: { requestId: string }) {
  const [target, setTarget] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    requestJson<{ recordId: string; answerId: string | null }>(
      `/api/assistant/records?requestId=${encodeURIComponent(requestId)}`,
      { signal: controller.signal },
    ).then(
      (found) => {
        if (!controller.signal.aborted) setTarget(found.answerId ?? found.recordId);
      },
      () => undefined,
    );
    return () => controller.abort();
  }, [requestId]);
  if (!target) return null;
  return (
    <Link
      href={traceHref(target)}
      className="mt-3 inline-block text-base text-accent hover:underline"
    >
      Open trace ›
    </Link>
  );
}

/** One assistant turn, with links to the data requests its tools made. */
export function AssistantRequestDetail({
  entry,
  retentionDays,
  onClose,
}: {
  entry: AssistantLogEntry;
  /** How long the organisation keeps request logs. */
  retentionDays: number;
  onClose: () => void;
}) {
  const fields: LogDetailField[] = [
    ["Started", detailDateFormatter.format(new Date(entry.startedAt))],
    [
      "Completed",
      entry.completedAt ? detailDateFormatter.format(new Date(entry.completedAt)) : "—",
    ],
    ["Surface", ASSISTANT_SURFACE_LABELS[entry.surface]],
    ["Served by", entry.draftId ? `Draft ${entry.draftId}` : "Published"],
    ["Thread", entry.threadId ?? "None"],
    ["Caller", entry.actorLabel],
    ["End user pseudonym", entry.endUserSubjectHash ?? "None"],
    ["Tenant", entry.tenantId ? tenantLabel(entry.tenantId) : "None"],
    ["Model", entry.model ?? "None"],
    ["Model requests", entry.modelRequests.toLocaleString()],
    ["Input tokens", entry.inputTokens.toLocaleString()],
    ["Output tokens", entry.outputTokens.toLocaleString()],
    ["Cache read tokens", entry.cacheReadTokens.toLocaleString()],
    ["Cache write tokens", entry.cacheWriteTokens.toLocaleString()],
    ["Status", String(entry.status)],
    ["Outcome", ASSISTANT_OUTCOME_LABELS[entry.outcome]],
    ["Error code", entry.errorCode ?? "None"],
    ["Duration", formatDuration(entry.durationMs)],
  ];

  return (
    <LogDetailSheet
      title="Assistant turn"
      closeLabel="Close turn details"
      requestId={entry.requestId}
      onClose={onClose}
    >
      <OpenTrace requestId={entry.requestId} />
      <LogDetailFields fields={fields} />
      <section className="mt-5" aria-labelledby="assistant-tools-heading">
        <h3 id="assistant-tools-heading" className="text-base font-medium text-foreground">
          Tool calls
        </h3>
        {entry.toolCalls.length === 0 ? (
          <p className="mt-2 text-base text-muted-foreground">No tools ran in this turn.</p>
        ) : (
          <ol className="mt-2 divide-y divide-border rounded-md border border-border">
            {entry.toolCalls.map((call, index) => (
              <li key={index} className="px-3 py-2 text-base">
                <div className="flex items-center justify-between gap-2">
                  <code className="font-mono text-foreground">{call.name}</code>
                  <span
                    className={
                      call.outcome === "ok"
                        ? "text-emerald-700 dark:text-emerald-400"
                        : "text-amber-700 dark:text-amber-300"
                    }
                  >
                    {call.outcome === "ok" ? "OK" : "Error"}
                  </span>
                </div>
                {call.requestIds.map((requestId) => (
                  <Link
                    key={requestId}
                    href={requestLogHref(requestId)}
                    className="mt-1 block truncate font-mono text-muted-foreground hover:underline"
                    title="Open the data request"
                  >
                    {requestId}
                  </Link>
                ))}
              </li>
            ))}
          </ol>
        )}
      </section>

      <LogDetailNote>
        Assistant turns are kept for {plural(retentionDays, "day")}. Messages, replies, tool inputs
        and query results are never recorded; the data requests a tool made are linked above.
      </LogDetailNote>
    </LogDetailSheet>
  );
}
