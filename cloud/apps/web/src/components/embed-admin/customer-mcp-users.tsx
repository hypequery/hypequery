"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ActionMenuItem, MoreActionsMenu } from "@/components/ui/action-menu";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DataTable } from "@/components/ui/data-table";
import type { DataTableColumnDef as ColumnDef } from "@/components/ui/data-table-features";
import { ErrorNotice } from "@/components/ui/error-notice";
import { LocalDateTime } from "@/components/ui/local-date-time";
import { PageSection } from "@/components/ui/page-section";
import { customerAccessApi, type TenantMcpGrant as Grant } from "@/lib/customer-access/client";

type Ending = { grant: Grant | null; pending: boolean; error: string | null };

const message = (failure: unknown) =>
  failure instanceof Error && failure.message ? failure.message : "Something went wrong.";

const userName = (grant: Grant) => grant.subjectLabel ?? grant.subject;

/**
 * One customer's users signed in to MCP through your login, on its
 * page in Settings › Customer access › Customers: end one connection, or all of them.
 */
export function CustomerMcpUsers({
  tenantKey,
  customerName,
  canManage,
}: {
  tenantKey: string;
  customerName: string;
  /** Listing end users' identifiers needs `embed:manage`, like the route. */
  canManage: boolean;
}) {
  const [grants, setGrants] = useState<Grant[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // `grant: null` is "End all".
  const [ending, setEnding] = useState<Ending | null>(null);

  // Each end reloads: only the latest read is shown, so a connection just
  // ended never reappears from an older list.
  const reads = useRef(0);
  const load = useCallback(() => {
    const read = ++reads.current;
    setLoadError(null);
    return customerAccessApi.tenantMcpGrants().then(
      (loaded) => {
        if (read === reads.current)
          setGrants(loaded.filter((grant) => grant.tenantKey === tenantKey));
      },
      (failure: unknown) => {
        if (read === reads.current) setLoadError(message(failure));
      },
    );
  }, [tenantKey]);
  useEffect(() => {
    if (!canManage) return;
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [canManage, load]);

  async function confirmEnd() {
    if (!ending) return;
    const { grant } = ending;
    setEnding({ grant, pending: true, error: null });
    try {
      await (grant
        ? customerAccessApi.revokeTenantMcpGrant(grant.id)
        : customerAccessApi.revokeTenantMcpGrants(tenantKey));
      setEnding(null);
      await load();
    } catch (failure) {
      setEnding({ grant, pending: false, error: message(failure) });
    }
  }

  // Stable columns (setEnding never changes), so a reload never remounts an open menu.
  const columns = useMemo<ColumnDef<Grant>[]>(
    () => [
      {
        id: "user",
        header: "User",
        cell: ({ row }) => (
          <div className="min-w-40">
            <p className="font-medium text-foreground">{userName(row.original)}</p>
            {row.original.subjectLabel && row.original.subjectLabel !== row.original.subject ? (
              <p className="mt-0.5 max-w-56 truncate font-mono text-text-dim">
                {row.original.subject}
              </p>
            ) : null}
          </div>
        ),
      },
      {
        id: "client",
        header: "Client",
        cell: ({ row }) => (
          <span className="text-muted-foreground">
            {row.original.clientName} ·{" "}
            <span className="font-mono">{row.original.permissionSet}</span>
          </span>
        ),
      },
      {
        id: "lastUsed",
        header: "Last used",
        cell: ({ row }) => (
          <span className="whitespace-nowrap text-muted-foreground">
            {row.original.lastUsedAt ? (
              <LocalDateTime value={row.original.lastUsedAt} />
            ) : (
              "Not used yet"
            )}
          </span>
        ),
      },
      {
        id: "actions",
        header: () => <span className="sr-only">Actions</span>,
        cell: ({ row }) => (
          <div className="flex justify-end">
            <MoreActionsMenu
              label={`Options for ${userName(row.original)}`}
              tooltip="Options"
              width="w-44"
            >
              <ActionMenuItem
                destructive
                onSelect={() => setEnding({ grant: row.original, pending: false, error: null })}
              >
                End connection
              </ActionMenuItem>
            </MoreActionsMenu>
          </div>
        ),
      },
    ],
    [],
  );

  return (
    <PageSection
      id="customer-mcp-users-heading"
      title="MCP users"
      description="Its users signed in to an MCP client through your login. Ending a connection stops it on its next MCP call; they can sign in again. To keep someone out, remove them at your identity provider or disable the customer."
      actions={
        canManage && grants?.length ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => setEnding({ grant: null, pending: false, error: null })}
          >
            End all
          </Button>
        ) : null
      }
    >
      {!canManage ? (
        <p className="text-base text-muted-foreground">
          Ask an organisation owner or admin to see who&apos;s connected.
        </p>
      ) : (
        <div className="space-y-3">
          {loadError ? <ErrorNotice message={loadError} onRetry={() => void load()} /> : null}
          {grants === null && loadError ? null : (
            <DataTable
              columns={columns}
              data={grants ?? []}
              loading={grants === null}
              loadingRows={2}
              ariaLabel={grants === null ? "Loading MCP users" : "MCP users"}
              emptyMessage={
                <span>
                  None of {customerName}&apos;s users are signed in to MCP. Customer sign-in for MCP
                  is in{" "}
                  <Link
                    href="/settings/customers/setup#customer-mcp-sign-in-heading"
                    className="text-foreground underline underline-offset-2"
                  >
                    Access setup
                  </Link>
                  .
                </span>
              }
            />
          )}
        </div>
      )}
      <ConfirmDialog
        open={ending !== null}
        title={
          ending?.grant
            ? `End ${userName(ending.grant)}'s connection?`
            : `End all of ${customerName}'s MCP connections?`
        }
        description={
          ending?.grant
            ? "Their MCP client is signed out on its next call. They can sign in again."
            : `Every ${customerName} user is signed out of MCP on their next call. They can sign in again; to keep them out, disable the customer.`
        }
        error={ending?.error}
        confirmLabel={ending?.grant ? "End connection" : "End all"}
        pendingLabel="Ending…"
        destructive
        pending={ending?.pending ?? false}
        onConfirm={() => void confirmEnd()}
        onCancel={() => setEnding(null)}
      />
    </PageSection>
  );
}
