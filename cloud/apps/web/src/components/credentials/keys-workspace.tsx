"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { RiAddLine as Plus, RiDeleteBinLine as Trash } from "@remixicon/react";
import { ActionMenuItem, MoreActionsMenu } from "@/components/ui/action-menu";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DataTable } from "@/components/ui/data-table";
import type { DataTableColumnDef as ColumnDef } from "@/components/ui/data-table-features";
import { PageContent, PageSection } from "@/components/ui/page-section";
import { SearchInput } from "@/components/ui/search-input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { KeyPolicy } from "@/lib/gateway-credentials/key-policy";
import { cn } from "@/lib/utils";
import { CreateKeyDialog, type CreatableKeyType } from "./create-key-dialog";
import type { KeyExample } from "./key-audience";
import { keysApi } from "./keys-api";
import {
  KEY_TYPE_LABELS,
  apiKeyRow,
  daysUntilExpiry,
  deployKeyRow,
  filterKeys,
  keyStatus,
  signingKeyRow,
  type KeyFilters,
  type KeyRow,
  type KeyType,
} from "./keys-model";
import { ErrorNotice } from "@/components/ui/error-notice";

const DATE = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" });
const formatDate = (value: string) => DATE.format(new Date(value));

function relative(value: string, now = Date.now()) {
  const minutes = Math.round((now - new Date(value).getTime()) / 60_000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return days < 30 ? `${days} d ago` : formatDate(value);
}

const REVOKE_EFFECT: Readonly<Record<KeyType, string>> = {
  api: "Requests with this key are refused from the next one. Anything that still uses it stops working.",
  deploy: "Deploys with this key are refused from the next one. Update your CI first.",
  signing:
    "Every token this key signed is refused from the next request, including ones that haven't expired. Move your server to another key first.",
  mcp: "The MCP client is signed out on its next request and has to be approved again.",
};

function StatusCell({ row }: { row: KeyRow }) {
  const status = keyStatus(row);
  const soon = daysUntilExpiry(row);
  return (
    <div className="whitespace-nowrap">
      {row.expiresAt ? (
        <span className={cn(soon !== null && "text-warning")}>
          {status === "expired" ? "Expired " : ""}
          {formatDate(row.expiresAt)}
        </span>
      ) : (
        <span className="text-muted-foreground">Never</span>
      )}
      {soon !== null ? (
        <p className="text-base text-warning">
          {soon <= 0 ? "Today" : `In ${soon} ${soon === 1 ? "day" : "days"}`}
        </p>
      ) : null}
    </div>
  );
}

function FilterSelect<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <Select value={value} onValueChange={(next) => onChange(next as T)}>
      <SelectTrigger aria-label={label} className="h-9 w-auto min-w-36 gap-1.5 text-base">
        <span className="text-muted-foreground">{label}</span>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/**
 * Settings › Keys: every secret a server or CI holds for this project
 * in one list, filterable by type and status, created from one dialog.
 * Customer access holds the rules for customers and links here for keys.
 */
export function KeysWorkspace({
  example = null,
  policy = null,
  signing = null,
}: {
  example?: KeyExample | null;
  /** The active release's roles and scopes; null before anything is published. */
  policy?: KeyPolicy | null;
  /** Shown to members who can see customer access; `canManage` lets them create and revoke. */
  signing?: { canManage: boolean } | null;
}) {
  const [rows, setRows] = useState<KeyRow[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [filters, setFilters] = useState<KeyFilters>({ query: "", type: "all", status: "active" });
  const [creating, setCreating] = useState(false);
  const [revoking, setRevoking] = useState<{
    row: KeyRow;
    pending: boolean;
    error: string | null;
  } | null>(null);

  const load = useCallback(async () => {
    try {
      const [api, deploy, signingKeys] = await Promise.all([
        keysApi.apiKeys(),
        keysApi.deployKeys(),
        signing ? keysApi.signingKeys() : Promise.resolve([]),
      ]);
      setRows([
        ...api.map(apiKeyRow),
        ...deploy.map(deployKeyRow),
        ...signingKeys.map(signingKeyRow),
      ]);
    } catch (failure) {
      setLoadError(failure instanceof Error ? failure.message : "Could not load keys.");
    }
  }, [signing]);
  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  const visible = useMemo(() => (rows ? filterKeys(rows, filters) : []), [rows, filters]);
  const presentTypes = useMemo(() => new Set(rows?.map((row) => row.type)), [rows]);
  const creatable: CreatableKeyType[] = signing?.canManage
    ? ["api", "deploy", "signing"]
    : ["api", "deploy"];

  const canRevoke = (row: KeyRow) => row.type !== "signing" || Boolean(signing?.canManage);

  async function confirmRevoke() {
    if (!revoking) return;
    const { row } = revoking;
    setRevoking({ row, pending: true, error: null });
    try {
      await keysApi.revoke(row.type, row.id);
      const revokedAt = new Date().toISOString();
      setRows(
        (current) =>
          current?.map((item) => (item.id === row.id ? { ...item, revokedAt } : item)) ?? current,
      );
      setRevoking(null);
    } catch (failure) {
      setRevoking({
        row,
        pending: false,
        error: failure instanceof Error ? failure.message : "Could not revoke the key.",
      });
    }
  }

  const columns: ColumnDef<KeyRow>[] = [
    {
      id: "key",
      header: "Key",
      cell: ({ row }) => {
        const status = keyStatus(row.original);
        return (
          <div className={cn("min-w-40", status !== "active" && "opacity-60")}>
            <p className="flex items-center gap-2 font-medium text-foreground">
              {row.original.name}
              {status !== "active" ? (
                <span className="rounded bg-border/40 px-1.5 py-0.5 text-xs font-normal text-muted-foreground">
                  {status === "revoked" ? "Revoked" : "Expired"}
                </span>
              ) : null}
            </p>
            <p
              className="mt-0.5 max-w-56 truncate font-mono text-base text-text-dim"
              title={row.original.hint}
            >
              {row.original.hint}
            </p>
          </div>
        );
      },
    },
    {
      id: "type",
      header: "Type",
      cell: ({ row }) => (
        <span className="whitespace-nowrap">{KEY_TYPE_LABELS[row.original.type]}</span>
      ),
    },
    {
      id: "access",
      header: "Access",
      cell: ({ row }) => (
        <p className="min-w-40 max-w-72 truncate text-muted-foreground" title={row.original.access}>
          {row.original.access}
        </p>
      ),
    },
    { id: "expires", header: "Expires", cell: ({ row }) => <StatusCell row={row.original} /> },
    {
      id: "lastUsed",
      header: "Last used",
      meta: { className: "hidden md:table-cell" },
      cell: ({ row }) => (
        <span className="whitespace-nowrap text-muted-foreground">
          {row.original.lastUsedAt
            ? relative(row.original.lastUsedAt)
            : row.original.type === "signing" || row.original.type === "mcp"
              ? "—"
              : "Never"}
        </span>
      ),
    },
    {
      id: "created",
      header: "Created",
      meta: { className: "hidden lg:table-cell" },
      cell: ({ row }) => (
        <span className="whitespace-nowrap text-muted-foreground">
          {formatDate(row.original.createdAt)}
        </span>
      ),
    },
    {
      id: "actions",
      header: () => <span className="sr-only">Actions</span>,
      cell: ({ row }) =>
        keyStatus(row.original) === "active" && canRevoke(row.original) ? (
          <MoreActionsMenu
            label={`Options for ${row.original.name}`}
            tooltip="Options"
            width="w-36"
          >
            <ActionMenuItem
              destructive
              onSelect={() => setRevoking({ row: row.original, pending: false, error: null })}
            >
              <Trash aria-hidden />
              Revoke
            </ActionMenuItem>
          </MoreActionsMenu>
        ) : null,
    },
  ];

  const typeOptions = [
    { value: "all" as const, label: "All" },
    ...(["api", "deploy", "signing", "mcp"] as const)
      .filter((type) => type !== "signing" || signing)
      .filter((type) => type !== "mcp" || presentTypes.has("mcp"))
      .map((type) => ({ value: type, label: `${KEY_TYPE_LABELS[type]}s` })),
  ];

  return (
    <PageContent>
      <PageSection
        id="keys-heading"
        title="Keys"
        description="Secrets your servers and CI use with hypequery. API keys query your data, deploy keys publish models, and signing keys sign tokens for your users. Each is shown once."
        actions={
          <Button size="sm" onClick={() => setCreating(true)}>
            <Plus aria-hidden />
            Create key
          </Button>
        }
      >
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <div className="w-full sm:w-64">
            <SearchInput
              aria-label="Search keys"
              placeholder="Search keys"
              value={filters.query}
              onChange={(event) => setFilters({ ...filters, query: event.target.value })}
            />
          </div>
          <FilterSelect<KeyType | "all">
            label="Type"
            value={filters.type}
            options={typeOptions}
            onChange={(type) => setFilters({ ...filters, type })}
          />
          <FilterSelect<"active" | "all">
            label="Status"
            value={filters.status}
            options={[
              { value: "active", label: "Active" },
              { value: "all", label: "All" },
            ]}
            onChange={(status) => setFilters({ ...filters, status })}
          />
        </div>

        {rows === null && loadError ? (
          <ErrorNotice
            message={loadError}
            onRetry={() => {
              setLoadError(null);
              void load();
            }}
          />
        ) : (
          <DataTable
            columns={columns}
            data={visible}
            pageSize={20}
            loading={rows === null}
            ariaLabel={rows === null ? "Loading keys" : "Keys"}
            emptyMessage={
              rows?.length === 0 ? (
                <span>
                  No keys yet.{" "}
                  <Button
                    type="button"
                    variant="link"
                    size="sm"
                    className="h-auto px-0"
                    onClick={() => setCreating(true)}
                  >
                    Create one
                  </Button>
                </span>
              ) : (
                "No keys match these filters."
              )
            }
          />
        )}
      </PageSection>

      <CreateKeyDialog
        open={creating}
        onOpenChange={setCreating}
        types={creatable}
        policy={policy}
        example={example}
        onCreated={(row) => setRows((current) => [row, ...(current ?? [])])}
      />

      <ConfirmDialog
        open={revoking !== null}
        title={revoking ? `Revoke ${revoking.row.name}?` : ""}
        description={revoking ? REVOKE_EFFECT[revoking.row.type] : ""}
        error={revoking?.error}
        confirmLabel="Revoke"
        pendingLabel="Revoking…"
        destructive
        pending={revoking?.pending ?? false}
        onConfirm={() => void confirmRevoke()}
        onCancel={() => setRevoking(null)}
      />
    </PageContent>
  );
}
