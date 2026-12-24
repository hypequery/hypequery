import type { DataTableColumnDef as ColumnDef } from "@/components/ui/data-table-features";
import { RiTimeLine as Clock3 } from "@remixicon/react";
import Link from "next/link";

import { ActionMenuItem, MoreActionsMenu } from "@/components/ui/action-menu";
import {
  isAssistantLogError,
  type AssistantLogEntry,
  type AssistantLogOutcome,
  type AssistantLogSurface,
} from "@/lib/request-logs/assistant-model";
import { cn } from "@/lib/utils";
import { dateFormatter, formatDuration } from "./request-log-format";

export const ASSISTANT_SURFACE_LABELS: Record<AssistantLogSurface, string> = {
  "cloud-chat": "App chat",
  "embedded-chat": "Embedded chat",
};

export const ASSISTANT_OUTCOME_LABELS: Record<AssistantLogOutcome, string> = {
  success: "Answered",
  "limit-reached": "Limit reached",
  rejected: "Rejected",
  refused: "Refused",
  truncated: "Too long",
  cancelled: "Cancelled",
  failed: "Failed",
};

export function formatTokens(value: number) {
  return value < 1_000 ? String(value) : `${(value / 1_000).toFixed(1)}k`;
}

/** Assistant turns: who asked, what ran, how it ended. Never what was said. */
export function assistantLogColumns({
  onSelect,
  draftNames = new Map(),
  tenantHref,
}: {
  onSelect: (entry: AssistantLogEntry) => void;
  draftNames?: ReadonlyMap<string, string>;
  tenantHref?: (tenantId: string) => string;
}): ColumnDef<AssistantLogEntry>[] {
  return [
    {
      accessorKey: "startedAt",
      header: "Time",
      cell: ({ row }) => (
        <span className="whitespace-nowrap text-base text-muted-foreground">
          {dateFormatter.format(new Date(row.original.startedAt))}
        </span>
      ),
    },
    {
      id: "turn",
      header: "Turn",
      cell: ({ row }) => {
        const entry = row.original;
        const draftName = entry.draftId ? draftNames.get(entry.draftId) : undefined;
        const tools = entry.toolCalls.length;
        return (
          <div className="flex w-full max-w-full flex-col items-start">
            <span className="flex w-full min-w-0 items-center gap-2 leading-4">
              <span className="rounded bg-muted px-1.5 py-0.5 text-base font-medium text-muted-foreground">
                {ASSISTANT_SURFACE_LABELS[entry.surface]}
              </span>
              {entry.draftId ? (
                <span
                  className="max-w-32 truncate rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-base font-medium text-amber-700 dark:text-amber-400"
                  title={draftName ? `Draft ${draftName}` : "Draft"}
                >
                  {draftName ?? "Draft"}
                </span>
              ) : null}
              <span className="min-w-0 truncate text-base text-foreground">
                {entry.model ?? "No model call"}
              </span>
            </span>
            <span className="mt-1 block w-full max-w-[28rem] truncate text-base leading-4 text-muted-foreground">
              {tools === 0
                ? "No tool calls"
                : `${tools} tool call${tools === 1 ? "" : "s"}: ${[
                    ...new Set(entry.toolCalls.map((call) => call.name)),
                  ].join(", ")}`}
            </span>
          </div>
        );
      },
    },
    {
      id: "caller",
      header: "Caller",
      cell: ({ row }) => {
        const entry = row.original;
        return (
          <span className="flex min-w-0 max-w-56 flex-col text-base leading-4">
            <span
              className="truncate text-foreground"
              title={entry.endUserSubjectHash ?? entry.actorLabel}
            >
              {entry.actorLabel}
            </span>
            {entry.tenantId ? (
              <span className="mt-1 truncate text-muted-foreground">
                {tenantHref ? (
                  <Link href={tenantHref(entry.tenantId)} className="font-mono hover:underline">
                    {entry.tenantId}
                  </Link>
                ) : (
                  <span className="font-mono">{entry.tenantId}</span>
                )}
              </span>
            ) : null}
          </span>
        );
      },
    },
    {
      accessorKey: "outcome",
      header: "Outcome",
      cell: ({ row }) => <OutcomeBadge entry={row.original} />,
    },
    {
      id: "tokens",
      header: "Tokens",
      cell: ({ row }) => (
        <span
          className="whitespace-nowrap text-base text-muted-foreground"
          title="Input · output tokens"
        >
          {formatTokens(row.original.inputTokens)} · {formatTokens(row.original.outputTokens)}
        </span>
      ),
    },
    {
      accessorKey: "durationMs",
      header: "Duration",
      cell: ({ row }) => (
        <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-base text-muted-foreground">
          <Clock3 className="size-3 text-muted-foreground" />
          {formatDuration(row.original.durationMs)}
        </span>
      ),
    },
    {
      // Row actions sit in a menu at the end of the row, as on every table.
      id: "actions",
      header: () => <span className="sr-only">Actions</span>,
      cell: ({ row }) => (
        <MoreActionsMenu label="Options for this turn" tooltip="Options" width="w-40">
          <ActionMenuItem onSelect={() => onSelect(row.original)}>View turn</ActionMenuItem>
        </MoreActionsMenu>
      ),
    },
  ];
}

function OutcomeBadge({ entry }: { entry: AssistantLogEntry }) {
  const error = isAssistantLogError(entry.outcome);
  return (
    <span
      className={cn(
        "inline-flex h-6 items-center justify-center whitespace-nowrap rounded px-2 text-base",
        entry.outcome === "success"
          ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
          : error
            ? "bg-amber-500/10 text-amber-700 dark:text-amber-300"
            : "bg-muted text-muted-foreground",
      )}
      title={entry.errorCode ?? undefined}
    >
      {ASSISTANT_OUTCOME_LABELS[entry.outcome]}
    </span>
  );
}
