"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { RiArrowLeftLine as BackIcon } from "@remixicon/react";
import { useRouter } from "next/navigation";
import { keysApi } from "@/components/credentials/keys-api";
import {
  KEY_TYPE_LABELS,
  apiKeyRow,
  type ApiCredential,
} from "@/components/credentials/keys-model";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DataTable } from "@/components/ui/data-table";
import type { DataTableColumnDef as ColumnDef } from "@/components/ui/data-table-features";
import { ErrorNotice } from "@/components/ui/error-notice";
import { LocalDateTime } from "@/components/ui/local-date-time";
import { PageContent, PageHeader, PageSection, SectionRow } from "@/components/ui/page-section";
import { Skeleton } from "@/components/ui/skeleton";
import {
  customerAccessApi,
  type CustomerView,
  type TenantLimitsView,
} from "@/lib/customer-access/client";
import { useAsyncAction } from "@/lib/client/use-async-action";
import { anyCustomerKeys, boundTo } from "./customer-access-model";
import { CustomerMcpUsers } from "./customer-mcp-users";
import { CustomerUsers } from "./customer-users";
import { REMOVE_CUSTOMER_WARNING } from "./customers-list";
import { LoadingRows } from "./loading-rows";

const message = (failure: unknown, fallback: string) =>
  failure instanceof Error && failure.message ? failure.message : fallback;

const linkClass = "text-foreground underline underline-offset-2";

/**
 * One customer's page in Settings › Customer access › Customers: its MCP users, the keys bound
 * to it, the limits it runs under, what the assistant is told about it, and
 * disabling or removing it.
 */
export function CustomerDetail({
  customerId,
  canManage,
  canReadKeys,
}: {
  customerId: string;
  canManage: boolean;
  canReadKeys: boolean;
}) {
  const [customer, setCustomer] = useState<CustomerView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(() => {
    setLoadError(null);
    customerAccessApi
      .customer(customerId)
      .then(setCustomer, (failure: unknown) =>
        setLoadError(message(failure, "Could not load the customer.")),
      );
  }, [customerId]);
  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  if (!customer) {
    return (
      <PageContent>
        {loadError ? (
          <div className="space-y-3">
            <ErrorNotice message={loadError} onRetry={load} />
            <Link href="/settings/customers" className={`text-base ${linkClass}`}>
              All customers
            </Link>
          </div>
        ) : (
          <div role="status" aria-label="Loading customer" aria-busy="true" className="space-y-3">
            <span className="sr-only">Loading customer…</span>
            <Skeleton aria-hidden="true" className="h-6 w-48" />
            <Skeleton aria-hidden="true" className="h-4 w-72" />
          </div>
        )}
      </PageContent>
    );
  }

  return (
    <PageContent>
      <Link
        href="/settings/customers"
        className="-mb-3 inline-flex items-center gap-1 text-base text-muted-foreground hover:text-foreground"
      >
        <BackIcon aria-hidden className="size-4" />
        Customers
      </Link>
      <PageHeader
        title={customer.displayName}
        description={
          <>
            Customer ID <span className="font-mono text-foreground">{customer.tenantKey}</span> ·{" "}
            {customer.enabled ? "Enabled" : "Disabled"}. Its requests are in{" "}
            <Link
              href={`/logs?range=7d&tenant=${encodeURIComponent(customer.tenantKey)}`}
              className={linkClass}
            >
              Logs
            </Link>
            .
          </>
        }
      />
      <CustomerUsers
        customerId={customer.id}
        customerName={customer.displayName}
        canManage={canManage}
      />
      {/* Disabling ends its MCP sign-ins: read them again. */}
      <CustomerMcpUsers
        key={String(customer.enabled)}
        tenantKey={customer.tenantKey}
        customerName={customer.displayName}
        canManage={canManage}
      />
      <CustomerKeys customer={customer} canReadKeys={canReadKeys} />
      <CustomerLimits />
      <CustomerNote customer={customer} />
      {canManage ? <DangerZone customer={customer} onChange={setCustomer} /> : null}
    </PageContent>
  );
}

function CustomerKeys({ customer, canReadKeys }: { customer: CustomerView; canReadKeys: boolean }) {
  const [credentials, setCredentials] = useState<ApiCredential[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const load = useCallback(() => {
    setLoadError(null);
    keysApi
      .apiKeys()
      .then(setCredentials, (failure: unknown) =>
        setLoadError(message(failure, "Could not load keys.")),
      );
  }, []);
  useEffect(() => {
    if (!canReadKeys) return;
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [canReadKeys, load]);

  const bound = credentials?.filter((credential) => boundTo(credential, customer.tenantKey)) ?? [];
  const anyCustomer = credentials ? anyCustomerKeys(credentials).length : 0;
  const columns: ColumnDef<ApiCredential>[] = [
    {
      id: "key",
      header: "Key",
      cell: ({ row }) => {
        const key = apiKeyRow(row.original);
        return (
          <div className="min-w-40">
            <p className="font-medium text-foreground">{key.name}</p>
            <p className="mt-0.5 font-mono text-text-dim">{key.hint}</p>
          </div>
        );
      },
    },
    {
      id: "type",
      header: "Type",
      cell: ({ row }) => (
        <span className="whitespace-nowrap">{KEY_TYPE_LABELS[apiKeyRow(row.original).type]}</span>
      ),
    },
    {
      id: "access",
      header: "Access",
      cell: ({ row }) => (
        <p className="max-w-72 truncate text-muted-foreground">{apiKeyRow(row.original).access}</p>
      ),
    },
    {
      id: "expires",
      header: "Expires",
      cell: ({ row }) => (
        <span className="whitespace-nowrap text-muted-foreground">
          {row.original.expiresAt ? (
            <LocalDateTime value={row.original.expiresAt} dateOnly />
          ) : (
            "Never"
          )}
        </span>
      ),
    },
  ];

  return (
    <PageSection
      id="customer-keys-heading"
      title="API keys"
      description={`Active keys and MCP connections bound to ${customer.displayName}. Create and revoke them in Keys.`}
      actions={
        <Button asChild size="sm" variant="outline">
          <Link href="/settings/keys">Open Keys</Link>
        </Button>
      }
    >
      {!canReadKeys ? (
        <p className="text-base text-muted-foreground">
          Ask an organisation owner or admin to see this project&apos;s keys.
        </p>
      ) : credentials === null && loadError ? (
        <ErrorNotice message={loadError} onRetry={load} />
      ) : (
        <div className="space-y-3">
          <DataTable
            columns={columns}
            data={bound}
            loading={credentials === null}
            loadingRows={1}
            ariaLabel={credentials === null ? "Loading keys" : "API keys"}
            emptyMessage={`No keys are bound to ${customer.displayName}.`}
          />
          {anyCustomer ? (
            <p className="text-base text-muted-foreground">
              {anyCustomer === 1 ? "1 other key acts" : `${anyCustomer} other keys act`} for any
              customer, {customer.displayName} included.
            </p>
          ) : null}
        </div>
      )}
    </PageSection>
  );
}

const LIMIT_ROWS = [
  ["requestsPerMinute", "Queries a minute"],
  ["dailyExecutions", "Queries a day (UTC)"],
  ["chatTokensPerMonth", "Embedded chat tokens a month (UTC)"],
] as const;

/** Limits are set per project and apply to each customer alike; there's no per-customer override. */
function CustomerLimits() {
  const [view, setView] = useState<TenantLimitsView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const load = useCallback(() => {
    setLoadError(null);
    customerAccessApi
      .tenantLimits()
      .then(setView, (failure: unknown) =>
        setLoadError(message(failure, "Could not load the customer limits.")),
      );
  }, []);
  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  return (
    <PageSection
      id="customer-limits-heading"
      title="Limits"
      description="Each customer in this project gets the same limits."
      actions={
        <Button asChild size="sm" variant="outline">
          <Link href="/settings/customers/limits">Open Limits</Link>
        </Button>
      }
    >
      {view ? (
        <dl className="text-base">
          {LIMIT_ROWS.map(([key, label]) => {
            const set = view.limits[key];
            return (
              <SectionRow key={key} className="justify-between border-b border-border">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="text-foreground">
                  {(set ?? view.defaults[key]).toLocaleString("en-US")}
                  {set === null ? <span className="text-text-dim"> (default)</span> : null}
                </dd>
              </SectionRow>
            );
          })}
        </dl>
      ) : loadError ? (
        <ErrorNotice message={loadError} onRetry={load} />
      ) : (
        <LoadingRows label="Loading limits" rows={3} />
      )}
    </PageSection>
  );
}

/** Read-only here: notes are written on the Context page, with the all-customers note. */
function CustomerNote({ customer }: { customer: CustomerView }) {
  const [note, setNote] = useState<string | null | undefined>(undefined);
  const [loadError, setLoadError] = useState<string | null>(null);
  const load = useCallback(() => {
    setLoadError(null);
    customerAccessApi
      .customerNote(customer.id)
      .then(setNote, (failure: unknown) =>
        setLoadError(message(failure, "Could not load the note.")),
      );
  }, [customer.id]);
  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  return (
    <PageSection
      id="customer-note-heading"
      title="Note for the assistant"
      description={`What the assistant is told about ${customer.displayName} when its users chat, on top of the note for all customers.`}
      actions={
        <Button asChild size="sm" variant="outline">
          <Link href={`/settings/customers/context?customer=${encodeURIComponent(customer.id)}`}>
            Open in Context
          </Link>
        </Button>
      }
    >
      {note === undefined ? (
        loadError ? (
          <ErrorNotice message={loadError} onRetry={load} />
        ) : (
          <LoadingRows label="Loading the note" rows={1} />
        )
      ) : (
        <p className="whitespace-pre-wrap text-base text-muted-foreground">
          {note ?? `No note about ${customer.displayName}.`}
        </p>
      )}
    </PageSection>
  );
}

function DangerZone({
  customer,
  onChange,
}: {
  customer: CustomerView;
  onChange: (customer: CustomerView) => void;
}) {
  const router = useRouter();
  const [confirming, setConfirming] = useState<"disable" | "remove" | null>(null);
  const action = useAsyncAction({ fallback: "Could not change the customer." });

  const setEnabled = (enabled: boolean) =>
    action.run(async () => {
      onChange(await customerAccessApi.setCustomerEnabled(customer.id, enabled));
      setConfirming(null);
    });
  const remove = () =>
    action.run(async () => {
      await customerAccessApi.removeCustomer(customer.id);
      setConfirming(null);
      router.push("/settings/customers");
    });

  return (
    <PageSection id="customer-danger-heading" title="Danger zone">
      <div className="text-base">
        <SectionRow className="justify-between border-b border-border">
          <div className="min-w-0 flex-1 basis-64">
            <p className="font-medium text-foreground">
              {customer.enabled ? "Disable customer" : "Enable customer"}
            </p>
            <p className="text-muted-foreground">
              {customer.enabled
                ? "Its users lose access on their next request and their MCP sign-ins end. You can enable it again."
                : "Its users get access again. Users signed out of MCP sign in again."}
            </p>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            loading={action.running && confirming === null}
            onClick={() => {
              action.reset();
              if (customer.enabled) setConfirming("disable");
              else void setEnabled(true);
            }}
          >
            {customer.enabled ? "Disable" : "Enable"}
          </Button>
        </SectionRow>
        <SectionRow className="justify-between">
          <div className="min-w-0 flex-1 basis-64">
            <p className="font-medium text-foreground">Remove customer</p>
            <p className="text-muted-foreground">
              Deletes its users&apos; chat threads and saved analyses and ends their MCP sign-ins.
              This can&apos;t be undone.
            </p>
          </div>
          <Button
            type="button"
            size="sm"
            variant="destructive"
            onClick={() => {
              action.reset();
              setConfirming("remove");
            }}
          >
            Remove
          </Button>
        </SectionRow>
        {action.error && confirming === null ? <ErrorNotice message={action.error} /> : null}
      </div>
      <ConfirmDialog
        open={confirming !== null}
        title={
          confirming === "remove"
            ? `Remove ${customer.displayName}?`
            : `Disable ${customer.displayName}?`
        }
        description={
          confirming === "remove"
            ? REMOVE_CUSTOMER_WARNING
            : "Its users lose access on their next request and their MCP sign-ins end. You can enable it again; they sign in to MCP again then."
        }
        error={confirming ? action.error : null}
        confirmLabel={confirming === "remove" ? "Remove customer" : "Disable customer"}
        pendingLabel={confirming === "remove" ? "Removing…" : "Disabling…"}
        destructive
        pending={action.running}
        onConfirm={() => void (confirming === "remove" ? remove() : setEnabled(false))}
        onCancel={() => setConfirming(null)}
      />
    </PageSection>
  );
}
