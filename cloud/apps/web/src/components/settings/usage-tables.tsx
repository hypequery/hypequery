"use client";

import { DataTable } from "@/components/ui/data-table";
import type { RowData } from "@tanstack/react-table";
import type { DataTableColumnDef as ColumnDef } from "@/components/ui/data-table-features";

/**
 * Usage by tenant (Settings → Usage), counts formatted on the server so
 * bigint totals stay exact.
 */
export type UsageTenantCell = {
  readonly name: string;
  /** Shown beside a named tenant. */
  readonly key: string | null;
  /** Members and unscoped keys: a muted "No customer" row. */
  readonly unscoped?: boolean;
};

export type TenantUsageRow = {
  readonly id: string;
  readonly tenant: UsageTenantCell;
  readonly project: string;
  readonly rest: string;
  readonly mcp: string;
  readonly total: string;
  readonly endUsers: string;
  readonly mcpAccess: string;
};

export type EmbedChatUsageRow = {
  readonly id: string;
  readonly tenant: UsageTenantCell;
  readonly project: string;
  readonly messages: string;
  readonly inputTokens: string;
  readonly outputTokens: string;
  readonly countedTokens: string;
};

const PHONE_HIDDEN = "hidden sm:table-cell";
const NUMBER = "text-right tabular-nums";

function Tenant({ tenant }: { tenant: UsageTenantCell }) {
  if (tenant.unscoped) return <span className="text-muted-foreground">{tenant.name}</span>;
  return (
    <>
      <span className="font-medium text-foreground">{tenant.name}</span>
      {tenant.key ? (
        <span className="ml-2 text-base text-muted-foreground">{tenant.key}</span>
      ) : null}
    </>
  );
}

function count<T extends RowData>(
  key: keyof T & string,
  header: string,
  className = NUMBER,
): ColumnDef<T> {
  return {
    id: key,
    header,
    cell: ({ row }) => String(row.original[key]),
    meta: { className },
  };
}

const tenantColumn = <T extends { tenant: UsageTenantCell }>(): ColumnDef<T> => ({
  id: "tenant",
  header: "Customer",
  cell: ({ row }) => <Tenant tenant={row.original.tenant} />,
});

const projectColumn = <T extends { project: string }>(): ColumnDef<T> => ({
  id: "project",
  header: "Project",
  cell: ({ row }) => <span className="text-muted-foreground">{row.original.project}</span>,
  meta: { className: PHONE_HIDDEN },
});

const tenantUsageColumns: ColumnDef<TenantUsageRow>[] = [
  tenantColumn(),
  projectColumn(),
  count("rest", "REST"),
  count("mcp", "MCP"),
  count("total", "Total", `${NUMBER} font-medium`),
  count("endUsers", "End users", `${NUMBER} ${PHONE_HIDDEN}`),
  {
    id: "mcpAccess",
    header: "MCP access",
    cell: ({ row }) => <span className="text-muted-foreground">{row.original.mcpAccess}</span>,
    meta: { className: PHONE_HIDDEN },
  },
];

const embedChatColumns: ColumnDef<EmbedChatUsageRow>[] = [
  tenantColumn(),
  projectColumn(),
  count("messages", "Messages"),
  count("inputTokens", "Input tokens", `${NUMBER} ${PHONE_HIDDEN}`),
  count("outputTokens", "Output tokens", `${NUMBER} ${PHONE_HIDDEN}`),
  count("countedTokens", "Counted tokens", `${NUMBER} font-medium`),
];

export function TenantUsageTable({ rows }: { rows: readonly TenantUsageRow[] }) {
  return (
    <DataTable
      columns={tenantUsageColumns}
      data={rows}
      pageSize={25}
      getRowId={(row) => row.id}
      ariaLabel="Executions by customer"
      emptyMessage="No customer has connected or queried this month."
    />
  );
}

export function EmbedChatUsageTable({ rows }: { rows: readonly EmbedChatUsageRow[] }) {
  return (
    <DataTable
      columns={embedChatColumns}
      data={rows}
      pageSize={25}
      getRowId={(row) => row.id}
      ariaLabel="Embedded chat by customer"
      emptyMessage="No embedded chat messages this month."
    />
  );
}
