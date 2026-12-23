"use client";

import { useCallback, useMemo, useState } from "react";
import Link from "next/link";
import { ActionMenuItem, MoreActionsMenu } from "@/components/ui/action-menu";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DataTable } from "@/components/ui/data-table";
import type { DataTableColumnDef as ColumnDef } from "@/components/ui/data-table-features";
import { ErrorNotice } from "@/components/ui/error-notice";
import { LocalDateTime } from "@/components/ui/local-date-time";
import { PageSection } from "@/components/ui/page-section";
import { useAsyncAction } from "@/lib/client/use-async-action";
import { useLoaded } from "@/lib/client/use-loaded";
import { customerAccessApi, type TenantMcpGrant as Grant } from "@/lib/customer-access/client";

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
  const read = useCallback(
    async () =>
      (await customerAccessApi.tenantMcpGrants()).filter((grant) => grant.tenantKey === tenantKey),
    [tenantKey],
  );
  const { data: grants, error: loadError, reload } = useLoaded(read, { enabled: canManage });
  // The connection to end, or "all" of them.
  const [ending, setEnding] = useState<Grant | "all" | null>(null);
  const one = ending === "all" ? null : ending;
  const end = useAsyncAction();
  const { reset } = end;
  const ask = useCallback(
    (next: Grant | "all") => {
      reset();
      setEnding(next);
    },
    [reset],
  );

  const confirmEnd = () =>
    end.run(async () => {
      await (one
        ? customerAccessApi.revokeTenantMcpGrant(one.id)
        : customerAccessApi.revokeTenantMcpGrants(tenantKey));
      setEnding(null);
      await reload();
    });

  // Stable columns (`ask` never changes), so a reload never remounts an open menu.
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
              <ActionMenuItem destructive onSelect={() => ask(row.original)}>
                End connection
              </ActionMenuItem>
            </MoreActionsMenu>
          </div>
        ),
      },
    ],
    [ask],
  );

  return (
    <PageSection
      id="customer-mcp-users-heading"
      title="MCP users"
      description="Its users signed in to an MCP client through your login. Ending a connection stops it on its next MCP call; they can sign in again. To keep someone out, remove them at your identity provider or disable the customer."
      actions={
        canManage && grants?.length ? (
          <Button type="button" size="sm" variant="outline" onClick={() => ask("all")}>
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
          {loadError ? <ErrorNotice message={loadError} onRetry={() => void reload()} /> : null}
          {!grants && loadError ? null : (
            <DataTable
              columns={columns}
              data={grants ?? []}
              loading={!grants}
              loadingRows={2}
              ariaLabel={!grants ? "Loading MCP users" : "MCP users"}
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
          one
            ? `End ${userName(one)}'s connection?`
            : `End all of ${customerName}'s MCP connections?`
        }
        description={
          one
            ? "Their MCP client is signed out on its next call. They can sign in again."
            : `Every ${customerName} user is signed out of MCP on their next call. They can sign in again; to keep them out, disable the customer.`
        }
        error={end.error}
        confirmLabel={one ? "End connection" : "End all"}
        pendingLabel="Ending…"
        destructive
        pending={end.running}
        onConfirm={() => void confirmEnd()}
        onCancel={() => setEnding(null)}
      />
    </PageSection>
  );
}
