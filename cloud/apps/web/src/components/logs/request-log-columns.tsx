import type { DataTableColumnDef as ColumnDef } from "@/components/ui/data-table-features";
import { failureExplanation } from "@/lib/request-logs/failure-explanations";
import {
  RiCheckLine as Check,
  RiTimeLine as Clock3,
  RiCloseCircleLine as XCircle,
} from "@remixicon/react";

import { toast } from "sonner";
import { ActionMenuItem, MoreActionsMenu } from "@/components/ui/action-menu";
import { humanizeDatasetName } from "@/lib/datasets/labels";
import Link from "next/link";
import {
  endUserDisplayName,
  type RequestLogEntry,
  ALL_CUSTOMERS_TENANT,
  tenantLabel,
} from "@/lib/request-logs/model";
import { refusalReasonFor } from "@/lib/request-logs/access-refusals";
import { cn } from "@/lib/utils";
import {
  cacheLabel,
  dateFormatter,
  formatDuration,
  formatRequestBody,
  formatRequestBodyPreview,
  statusTone,
} from "./request-log-format";

export function requestLogColumns({
  onSelect,
  draftNames = new Map(),
  tenantHref,
}: {
  onSelect: (entry: RequestLogEntry) => void;
  /** Names for this project's drafts, to label staging traffic. */
  draftNames?: ReadonlyMap<string, string>;
  /** Logs filtered to one customer, with its activity. */
  tenantHref?: (tenantId: string) => string;
}): ColumnDef<RequestLogEntry>[] {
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
      id: "request",
      header: "Query",
      cell: ({ row }) => (
        <RequestIdentity
          entry={row.original}
          draftName={row.original.draftId ? draftNames.get(row.original.draftId) : undefined}
        />
      ),
    },
    {
      id: "caller",
      header: "Caller",
      cell: ({ row }) => <Caller entry={row.original} tenantHref={tenantHref} />,
    },
    {
      accessorKey: "status",
      header: "Status",
      cell: ({ row }) => <StatusBadge status={row.original.status} />,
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
      accessorKey: "cacheStatus",
      header: "Cache",
      cell: ({ row }) => <CacheBadge status={row.original.cacheStatus} />,
    },
    {
      // Row actions sit in a menu at the end of the row, as on every table.
      id: "actions",
      header: () => <span className="sr-only">Actions</span>,
      cell: ({ row }) => (
        <MoreActionsMenu
          label={`Options for request ${row.original.requestId}`}
          tooltip="Options"
          width="w-44"
        >
          <ActionMenuItem onSelect={() => onSelect(row.original)}>View request</ActionMenuItem>
          <ActionMenuItem
            onSelect={() =>
              void navigator.clipboard
                .writeText(row.original.requestId)
                .then(() => toast.success("Request ID copied"))
                .catch(() => toast.error("Could not copy the request ID."))
            }
          >
            Copy request ID
          </ActionMenuItem>
        </MoreActionsMenu>
      ),
    },
  ];
}

function RequestIdentity({ entry, draftName }: { entry: RequestLogEntry; draftName?: string }) {
  const query =
    entry.requestBody == null
      ? `${entry.method.toUpperCase()} ${entry.path}`
      : formatRequestBodyPreview(entry.requestBody);
  const queryTitle = entry.requestBody == null ? query : formatRequestBody(entry.requestBody);
  const datasetLabel = entry.datasetName ? humanizeDatasetName(entry.datasetName) : null;
  const refusal = entry.operation === "access" ? refusalReasonFor(entry.failureCode) : null;
  // A failed query says what failed in its row, not only its status.
  const failure =
    entry.operation === "access"
      ? null
      : failureExplanation(entry.failureCode, entry.outcomeCategory);
  const dataset =
    entry.operation === "access"
      ? `Refused: ${refusal?.title ?? "access"}`
      : entry.operation === "dataset-list"
        ? "List datasets"
        : entry.operation === "dataset-schema"
          ? `${datasetLabel ?? "Dataset"} schema`
          : entry.operation === "event-query"
            ? `${datasetLabel ?? "Dataset"} funnel or retention`
            : (datasetLabel ?? "Dataset query");

  return (
    <div className="flex w-full max-w-full flex-col items-start">
      <span className="flex w-full min-w-0 items-center gap-2 leading-4">
        <span className="rounded bg-muted px-1.5 py-0.5 text-base font-medium text-muted-foreground">
          {entry.transport.toUpperCase()}
        </span>
        {entry.draftId ? (
          <span
            className="max-w-32 truncate rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-base font-medium text-amber-700 dark:text-amber-400"
            title={draftName ? `Draft ${draftName}` : "Draft"}
          >
            {draftName ?? "Draft"}
          </span>
        ) : null}
        <span className="min-w-0 truncate text-base text-foreground">{dataset}</span>
        {entry.origin?.kind === "dashboard-tile" ? (
          <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-base text-muted-foreground">
            Dashboard
          </span>
        ) : null}
      </span>
      {failure ? (
        <span
          className="mt-1 block w-full max-w-[28rem] truncate text-base leading-4 text-destructive"
          title={`${failure.title}: ${failure.explanation}`}
        >
          {failure.title}
          {entry.failureDetail?.fields?.length
            ? `: ${entry.failureDetail.fields.join(", ")}`
            : entry.failureDetail?.path
              ? ` at ${entry.failureDetail.path}`
              : ""}
        </span>
      ) : null}
      <span
        className="mt-1 block w-full max-w-[28rem] truncate text-base leading-4 text-muted-foreground"
        title={queryTitle}
      >
        {query}
      </span>
    </div>
  );
}

/**
 * Who made the request: the end user when there is one, with the key
 * they acted under beneath, and the customer it was scoped to.
 */
function Caller({
  entry,
  tenantHref,
}: {
  entry: RequestLogEntry;
  tenantHref?: (tenantId: string) => string;
}) {
  return (
    <span className="flex min-w-0 max-w-56 flex-col text-base leading-4">
      <span
        className="truncate text-foreground"
        title={entry.endUser ? entry.endUser.subjectHash : entry.actorLabel}
      >
        {entry.endUser ? endUserDisplayName(entry.endUser) : entry.actorLabel}
      </span>
      <span className="mt-1 truncate text-muted-foreground">
        {entry.endUser ? `via ${entry.actorLabel}` : null}
        {entry.endUser && entry.tenantId ? " · " : null}
        {entry.tenantId === ALL_CUSTOMERS_TENANT ? (
          <span>{tenantLabel(entry.tenantId)}</span>
        ) : entry.tenantId ? (
          tenantHref ? (
            <Link href={tenantHref(entry.tenantId)} className="font-mono hover:underline">
              {entry.tenantId}
            </Link>
          ) : (
            <span className="font-mono">{entry.tenantId}</span>
          )
        ) : null}
      </span>
    </span>
  );
}

function StatusBadge({ status }: { status: number }) {
  const Icon = status >= 200 && status < 400 ? Check : status >= 400 ? XCircle : null;
  return (
    <span
      className={cn(
        "inline-flex h-6 min-w-11 items-center justify-center rounded px-2 text-base",
        statusTone(status),
      )}
    >
      {Icon ? <Icon className="mr-1 size-3" /> : null}
      {status}
    </span>
  );
}

function CacheBadge({ status }: { status: RequestLogEntry["cacheStatus"] }) {
  return (
    <span
      className={cn(
        "rounded px-2 py-1 text-base uppercase tracking-[0.06em]",
        status === "hit"
          ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
          : "bg-muted text-muted-foreground",
      )}
    >
      {cacheLabel(status)}
    </span>
  );
}
