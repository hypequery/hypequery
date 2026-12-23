"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { RiAddLine as Plus } from "@remixicon/react";
import { keysApi } from "@/components/credentials/keys-api";
import type { ApiCredential } from "@/components/credentials/keys-model";
import { ActionMenuItem, MoreActionsMenu } from "@/components/ui/action-menu";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DataTable } from "@/components/ui/data-table";
import type { DataTableColumnDef as ColumnDef } from "@/components/ui/data-table-features";
import { ErrorNotice } from "@/components/ui/error-notice";
import { PageContent, PageSection } from "@/components/ui/page-section";
import { SearchInput } from "@/components/ui/search-input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  customerAccessApi,
  type CustomerView,
  type EmbedSettingsView,
  type TenantMcpGrant,
} from "@/lib/customer-access/client";
import { AddCustomerDialog } from "./add-customer-dialog";
import { accessSummary, connectionsByCustomer } from "./customer-access-model";

type StatusFilter = "all" | "enabled" | "disabled";

/** A customer's own page in Settings › Customer access › Customers. */
export const customerHref = (customer: Pick<CustomerView, "id">) =>
  `/settings/customers/${encodeURIComponent(customer.id)}`;

export const REMOVE_CUSTOMER_WARNING =
  "Its users lose access on their next request. Their chat threads and saved analyses are deleted and their MCP sign-ins end. This can't be undone. To pause access instead, disable the customer.";

const message = (failure: unknown, fallback: string) =>
  failure instanceof Error && failure.message ? failure.message : fallback;

/**
 * Settings › Customer access › Customers: every customer of this project in one table, with how
 * each reaches its data (MCP users, keys bound to it), filterable and opened
 * into its own page. Laid out like Settings › Keys.
 */
export function CustomersList({
  canManage,
  canReadKeys,
  canManageAccess = false,
  apiOrigin,
}: {
  /** Add, enable, disable and remove (`embed:manage`); also what lists MCP users. */
  canManage: boolean;
  /** Read the project's API keys (`credentials:manage`), to count those bound to each customer. */
  canReadKeys: boolean;
  /** Change how customers are registered (`embed:manage` and `credentials:manage`). */
  canManageAccess?: boolean;
  apiOrigin: string | null;
}) {
  const router = useRouter();
  const [customers, setCustomers] = useState<CustomerView[] | null>(null);
  const [grants, setGrants] = useState<readonly TenantMcpGrant[] | null>(null);
  const [credentials, setCredentials] = useState<readonly ApiCredential[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<StatusFilter>("all");
  const [adding, setAdding] = useState(false);
  // Kept while the dialog closes, so its content doesn't switch during the exit animation.
  const [purpose, setPurpose] = useState<"manual" | "sync">("manual");
  const openDialog = (next: "manual" | "sync") => {
    setPurpose(next);
    setAdding(true);
  };
  const [settings, setSettings] = useState<EmbedSettingsView | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [removing, setRemoving] = useState<{
    customer: CustomerView;
    pending: boolean;
    error: string | null;
  } | null>(null);

  const load = useCallback(async () => {
    setLoadError(null);
    // Connections are extra: the table shows without them, with "—" for what couldn't be read.
    const [list, loadedSettings, loadedGrants, loadedCredentials] = await Promise.all([
      customerAccessApi.customers().catch((failure: unknown) => {
        setLoadError(message(failure, "Could not load customers."));
        return null;
      }),
      customerAccessApi.settings().catch(() => null),
      canManage ? customerAccessApi.tenantMcpGrants().catch(() => null) : null,
      canReadKeys ? keysApi.apiKeys().catch(() => null) : null,
    ]);
    if (list) setCustomers(list);
    setSettings(loadedSettings);
    setGrants(loadedGrants);
    setCredentials(loadedCredentials);
  }, [canManage, canReadKeys]);
  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  const connections = useMemo(
    () =>
      connectionsByCustomer(
        (customers ?? []).map((customer) => customer.tenantKey),
        grants,
        credentials,
      ),
    [customers, grants, credentials],
  );

  const visible = useMemo(() => {
    const term = query.trim().toLowerCase();
    return (customers ?? []).filter(
      (customer) =>
        (status === "all" || customer.enabled === (status === "enabled")) &&
        (!term ||
          customer.displayName.toLowerCase().includes(term) ||
          customer.tenantKey.toLowerCase().includes(term)),
    );
  }, [customers, query, status]);

  async function setEnabled(customer: CustomerView, enabled: boolean) {
    setBusyId(customer.id);
    setActionError(null);
    try {
      const updated = await customerAccessApi.setCustomerEnabled(customer.id, enabled);
      setCustomers(
        (current) => current?.map((item) => (item.id === customer.id ? updated : item)) ?? current,
      );
      // Disabling ended its MCP sign-ins.
      if (!enabled)
        setGrants((current) => current?.filter((g) => g.tenantKey !== customer.tenantKey) ?? null);
    } catch (failure) {
      setActionError(message(failure, "Could not change the customer."));
    } finally {
      setBusyId(null);
    }
  }

  async function confirmRemove() {
    if (!removing) return;
    const { customer } = removing;
    setRemoving({ customer, pending: true, error: null });
    try {
      await customerAccessApi.removeCustomer(customer.id);
      setCustomers((current) => current?.filter((item) => item.id !== customer.id) ?? current);
      setRemoving(null);
    } catch (failure) {
      setRemoving({
        customer,
        pending: false,
        error: message(failure, "Could not remove the customer."),
      });
    }
  }

  const columns: ColumnDef<CustomerView>[] = [
    {
      id: "customer",
      header: "Customer",
      cell: ({ row }) => (
        <div className="min-w-40">
          <Link
            href={customerHref(row.original)}
            className="font-medium text-foreground underline-offset-2 hover:underline"
          >
            {row.original.displayName}
          </Link>
          <p className="mt-0.5 font-mono text-text-dim">{row.original.tenantKey}</p>
        </div>
      ),
    },
    {
      id: "status",
      header: "Status",
      cell: ({ row }) => (
        <span className={row.original.enabled ? "text-foreground" : "text-text-dim"}>
          {row.original.enabled ? "Enabled" : "Disabled"}
        </span>
      ),
    },
    {
      id: "access",
      header: "Access",
      cell: ({ row }) => (
        <span className="whitespace-nowrap text-muted-foreground">
          {accessSummary(connections.get(row.original.tenantKey))}
        </span>
      ),
    },
    {
      id: "actions",
      header: () => <span className="sr-only">Actions</span>,
      cell: ({ row }) => (
        <div className="flex justify-end">
          <MoreActionsMenu
            label={`Options for ${row.original.displayName}`}
            tooltip="Options"
            width="w-36"
          >
            <ActionMenuItem onSelect={() => router.push(customerHref(row.original))}>
              Open
            </ActionMenuItem>
            {canManage ? (
              <>
                <ActionMenuItem
                  disabled={busyId === row.original.id}
                  onSelect={() => void setEnabled(row.original, !row.original.enabled)}
                >
                  {row.original.enabled ? "Disable" : "Enable"}
                </ActionMenuItem>
                <ActionMenuItem
                  destructive
                  disabled={busyId === row.original.id}
                  onSelect={() =>
                    setRemoving({ customer: row.original, pending: false, error: null })
                  }
                >
                  Remove
                </ActionMenuItem>
              </>
            ) : null}
          </MoreActionsMenu>
        </div>
      ),
    },
  ];

  const enabledCount = customers?.filter((customer) => customer.enabled).length ?? 0;
  return (
    <PageContent>
      <PageSection
        id="customers-heading"
        title="Customers"
        description="By the customer ID your data uses. An end user's token names one; disabling a customer ends its users' access on their next request."
        actions={
          canManage ? (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" onClick={() => openDialog("sync")}>
                Sync customers
              </Button>
              <Button size="sm" variant="outline" onClick={() => openDialog("manual")}>
                <Plus aria-hidden />
                Add manually
              </Button>
            </div>
          ) : null
        }
      >
        {settings ? (
          <p className="mb-4 text-base">
            <span className="text-muted-foreground">Registration: </span>
            {settings.tenantRegistration === "listed"
              ? "Registered customers only"
              : "Register on first sign-in"}
            {canManageAccess ? (
              <>
                {" "}
                <Link
                  href="/settings/customers/setup#customer-access-step-3"
                  className="font-medium underline underline-offset-2"
                >
                  Change
                </Link>
              </>
            ) : null}
          </p>
        ) : null}
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <div className="w-full sm:w-64">
            <SearchInput
              aria-label="Search customers"
              placeholder="Search customers"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          <Select value={status} onValueChange={(next) => setStatus(next as StatusFilter)}>
            <SelectTrigger aria-label="Status" className="h-9 w-auto min-w-36 gap-1.5 text-base">
              <span className="text-muted-foreground">Status</span>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All</SelectItem>
              <SelectItem value="enabled">Enabled</SelectItem>
              <SelectItem value="disabled">Disabled</SelectItem>
            </SelectContent>
          </Select>
          {customers ? (
            <span className="ml-auto text-base text-text-dim">
              {enabledCount} of {customers.length} enabled
            </span>
          ) : null}
        </div>

        {actionError ? <ErrorNotice message={actionError} className="mb-3" /> : null}
        {customers === null && loadError ? (
          <ErrorNotice message={loadError} onRetry={() => void load()} />
        ) : (
          <DataTable
            columns={columns}
            data={visible}
            pageSize={20}
            loading={customers === null}
            ariaLabel={customers === null ? "Loading customers" : "Customers"}
            emptyMessage={
              customers?.length === 0
                ? canManage
                  ? "No customers yet. Add one, or sync them from your backend."
                  : "No customers yet."
                : "No customers match these filters."
            }
          />
        )}
      </PageSection>

      <AddCustomerDialog
        open={adding}
        purpose={purpose}
        onOpenChange={setAdding}
        apiOrigin={apiOrigin}
        onAdded={(customer) =>
          setCustomers((current) =>
            [...(current ?? []), customer].sort((a, b) => a.tenantKey.localeCompare(b.tenantKey)),
          )
        }
      />

      <ConfirmDialog
        open={removing !== null}
        title={removing ? `Remove ${removing.customer.displayName}?` : ""}
        description={REMOVE_CUSTOMER_WARNING}
        error={removing?.error}
        confirmLabel="Remove customer"
        pendingLabel="Removing…"
        destructive
        pending={removing?.pending ?? false}
        onConfirm={() => void confirmRemove()}
        onCancel={() => setRemoving(null)}
      />
    </PageContent>
  );
}
