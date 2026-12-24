"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { traceHref } from "@/lib/dashboards/routes";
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
import type { AssistantLogEntry } from "@/lib/request-logs/assistant-model";
import { ASSISTANT_OUTCOME_LABELS, ASSISTANT_SURFACE_LABELS } from "./assistant-log-columns";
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
    fetch(`/api/assistant/records?requestId=${encodeURIComponent(requestId)}`, {
      signal: controller.signal,
    })
      .then((response) => (response.ok ? response.json() : null))
      .then((found: { recordId: string; answerId: string | null } | null) => {
        if (found) setTarget(found.answerId ?? found.recordId);
      })
      .catch(() => undefined);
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
  onClose,
}: {
  entry: AssistantLogEntry;
  onClose: () => void;
}) {
  const fields = [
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
    ["Tenant", entry.tenantId ?? "None"],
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
  ] as const;

  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <SheetContent hideClose aria-describedby={`assistant-description-${entry.requestId}`}>
        <div className="flex h-12 shrink-0 items-center justify-between border-b border-border px-4">
          <SheetHeader className="min-w-0 space-y-0">
            <SheetTitle>Assistant turn</SheetTitle>
            <SheetDescription
              id={`assistant-description-${entry.requestId}`}
              className="mt-0.5 truncate font-mono text-base text-muted-foreground"
            >
              {entry.requestId}
            </SheetDescription>
          </SheetHeader>
          <SheetClose asChild>
            <IconButton
              type="button"
              variant="ghost"
              tooltip="Close turn details"
              aria-label="Close turn details"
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
          <OpenTrace requestId={entry.requestId} />

          <dl className="mt-5 divide-y divide-border border-y border-border">
            {fields.map(([label, value]) => (
              <div key={label} className="grid grid-cols-[7rem_minmax(0,1fr)] gap-3 py-3 text-base">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="min-w-0 break-words text-foreground">{value}</dd>
              </div>
            ))}
          </dl>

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
                        href={`/logs?q=${encodeURIComponent(requestId)}&range=7d`}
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

          <div className="mt-5 rounded-md bg-muted px-3.5 py-3 text-base leading-5 text-muted-foreground">
            Assistant turns are kept for seven days. Messages, replies, tool inputs and query
            results are never recorded; the data requests a tool made are linked above.
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}
