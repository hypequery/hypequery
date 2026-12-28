"use client";

import { useCallback, useMemo, useState } from "react";
import { RiAddLine as Plus, RiDeleteBinLine as Trash } from "@remixicon/react";
import { ActionMenuItem, MoreActionsMenu } from "@/components/ui/action-menu";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DataTable } from "@/components/ui/data-table";
import type { DataTableColumnDef as ColumnDef } from "@/components/ui/data-table-features";
import { PageContent, PageSection } from "@/components/ui/page-section";
import { SearchInput } from "@/components/ui/search-input";
import { FilterSelect } from "@/components/ui/filter-select";
import { useAsyncAction } from "@/lib/client/use-async-action";
import { useLoaded } from "@/lib/client/use-loaded";
import type { KeyPolicy } from "@/lib/gateway-credentials/key-policy";
import { formatDay, timeAgo } from "@/lib/text/date";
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
          {formatDay(row.expiresAt)}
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
  const [filters, setFilters] = useState<KeyFilters>({ query: "", type: "all", status: "active" });
  const [creating, setCreating] = useState(false);
  const [revoking, setRevoking] = useState<KeyRow | null>(null);
  const revoke = useAsyncAction({ fallback: "Could not revoke the key." });

  const showSigning = signing !== null;
  const read = useCallback(async (): Promise<KeyRow[]> => {
    const [api, deploy, signingKeys] = await Promise.all([
      keysApi.apiKeys(),
      keysApi.deployKeys(),
      showSigning ? keysApi.signingKeys() : [],
    ]);
    return [...api.map(apiKeyRow), ...deploy.map(deployKeyRow), ...signingKeys.map(signingKeyRow)];
  }, [showSigning]);
  const {
    data: rows,
    setData: setRows,
    error: loadError,
    reload,
  } = useLoaded(read, { fallback: "Could not load keys." });

  const visible = useMemo(() => (rows ? filterKeys(rows, filters) : []), [rows, filters]);
  const presentTypes = useMemo(() => new Set(rows?.map((row) => row.type)), [rows]);
  const creatable: CreatableKeyType[] = signing?.canManage
    ? ["api", "deploy", "signing"]
    : ["api", "deploy"];

  const canRevoke = (row: KeyRow) => row.type !== "signing" || Boolean(signing?.canManage);

  const confirmRevoke = (row: KeyRow) =>
    revoke.run(async () => {
      await keysApi.revoke(row.type, row.id);
      const revokedAt = new Date().toISOString();
      setRows((current) =>
        current?.map((item) => (item.id === row.id ? { ...item, revokedAt } : item)),
      );
      setRevoking(null);
    });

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
            ? timeAgo(row.original.lastUsedAt)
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
          {formatDay(row.original.createdAt)}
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
              onSelect={() => {
                revoke.reset();
                setRevoking(row.original);
              }}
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

        {!rows && loadError ? (
          <ErrorNotice message={loadError} onRetry={() => void reload()} />
        ) : (
          <DataTable
            columns={columns}
            data={visible}
            pageSize={20}
            loading={!rows}
            ariaLabel={!rows ? "Loading keys" : "Keys"}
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
        title={revoking ? `Revoke ${revoking.name}?` : ""}
        description={revoking ? REVOKE_EFFECT[revoking.type] : ""}
        error={revoke.error}
        confirmLabel="Revoke"
        pendingLabel="Revoking…"
        destructive
        pending={revoke.running}
        onConfirm={() => revoking && void confirmRevoke(revoking)}
        onCancel={() => setRevoking(null)}
      />
    </PageContent>
  );
}
