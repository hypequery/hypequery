"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { DataTable } from "@/components/ui/data-table";
import type { DataTableColumnDef as ColumnDef } from "@/components/ui/data-table-features";
import { ErrorNotice } from "@/components/ui/error-notice";
import { LocalDateTime } from "@/components/ui/local-date-time";
import { PageSection } from "@/components/ui/page-section";
import { SearchInput } from "@/components/ui/search-input";
import { customerAccessApi, type EndUserSummary } from "@/lib/customer-access/client";

const number = new Intl.NumberFormat("en-GB");
const count = (value: number) => (value ? number.format(value) : "—");

/** Above this many users, the section offers a search. */
const SEARCH_FROM = 10;

/**
 * One customer's users (the app keeps no profiles), on its page
 * in Settings › Customer access › Customers: each by the ID your tokens name, with what
 * they've done, most recently active first. Read-only; MCP connections are
 * ended in the section below.
 */
export function CustomerUsers({
  customerId,
  customerName,
  canManage,
}: {
  customerId: string;
  customerName: string;
  /** Listing end users' identifiers needs `embed:manage`, like the route. */
  canManage: boolean;
}) {
  const [users, setUsers] = useState<EndUserSummary[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [query, setQuery] = useState("");

  const load = useCallback(() => {
    setLoadError(null);
    customerAccessApi
      .tenantUsers(customerId)
      .then(setUsers, (failure: unknown) =>
        setLoadError(
          failure instanceof Error && failure.message ? failure.message : "Could not load users.",
        ),
      );
  }, [customerId]);
  useEffect(() => {
    if (!canManage) return;
    const timer = window.setTimeout(load, 0);
    return () => window.clearTimeout(timer);
  }, [canManage, load]);

  const columns = useMemo<ColumnDef<EndUserSummary>[]>(
    () => [
      {
        id: "user",
        header: "User",
        cell: ({ row }) => (
          <div className="min-w-40">
            <p className="max-w-64 truncate font-medium text-foreground">
              {row.original.label ?? <span className="font-mono">{row.original.subject}</span>}
            </p>
            {row.original.label && row.original.label !== row.original.subject ? (
              <p className="mt-0.5 max-w-64 truncate font-mono text-text-dim">
                {row.original.subject}
              </p>
            ) : null}
          </div>
        ),
      },
      {
        id: "lastActive",
        header: "Last active",
        cell: ({ row }) => (
          <span className="whitespace-nowrap text-muted-foreground">
            {row.original.lastActiveAt ? <LocalDateTime value={row.original.lastActiveAt} /> : "—"}
          </span>
        ),
      },
      {
        id: "messages",
        header: "Messages today · 30 days",
        cell: ({ row }) => (
          <span className="whitespace-nowrap tabular-nums text-muted-foreground">
            {count(row.original.messagesToday)} · {count(row.original.messagesLast30Days)}
          </span>
        ),
      },
      {
        id: "chats",
        header: "Chats",
        cell: ({ row }) => (
          <span className="tabular-nums text-muted-foreground">{count(row.original.chats)}</span>
        ),
      },
      {
        id: "dashboards",
        header: "Dashboards",
        cell: ({ row }) => (
          <span className="tabular-nums text-muted-foreground">
            {count(row.original.dashboards)}
          </span>
        ),
      },
      {
        id: "mcp",
        header: "MCP",
        cell: ({ row }) => (
          <span className="text-muted-foreground">
            {row.original.mcpConnections ? "Connected" : "—"}
          </span>
        ),
      },
    ],
    [],
  );

  const term = query.trim().toLowerCase();
  const shown = (users ?? []).filter(
    (user) =>
      !term ||
      user.subject.toLowerCase().includes(term) ||
      (user.label ?? "").toLowerCase().includes(term),
  );

  return (
    <PageSection
      id="customer-users-heading"
      title="Users"
      description="Everyone at this customer who has used the embed or MCP, by the user ID your app sends. hypequery keeps no profiles; names appear for users who signed in to MCP."
    >
      {!canManage ? (
        <p className="text-base text-muted-foreground">
          Ask an organisation owner or admin to see this customer&apos;s users.
        </p>
      ) : (
        <div className="space-y-3">
          {loadError ? <ErrorNotice message={loadError} onRetry={load} /> : null}
          {users && users.length > SEARCH_FROM ? (
            <div className="max-w-xs">
              <SearchInput
                aria-label="Search users"
                placeholder="Search users"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                className="h-8"
              />
            </div>
          ) : null}
          {users === null && loadError ? null : (
            <DataTable
              columns={columns}
              data={shown}
              loading={users === null}
              loadingRows={3}
              ariaLabel={users === null ? "Loading users" : "Users"}
              getRowId={(user) => user.subject}
              emptyMessage={
                term
                  ? "No users match."
                  : `None of ${customerName}'s users have used the embed or MCP yet.`
              }
            />
          )}
        </div>
      )}
    </PageSection>
  );
}
