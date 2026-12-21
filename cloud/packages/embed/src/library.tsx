import { useCallback, useEffect, useState } from "react";
import { RiAddLine as Plus } from "@remixicon/react";
import { useEmbed } from "./context";
import type { DashboardSummary } from "./protocol";
import { Button } from "./ui/button";
import {
  DashboardCard,
  editedLabel,
  tileCountLabel,
  type DashboardCardData,
} from "./ui/dashboard/library/dashboard-card";
import { DashboardCardMenu } from "./ui/dashboard/library/dashboard-card-menu";
import { DashboardCollection } from "./ui/dashboard/library/dashboard-collection";
import {
  asCardResult,
  useDashboardCardActions,
  type DashboardCardApi,
} from "./ui/dashboard/library/use-card-actions";
import { blankDashboard } from "./ui/dashboard/lib/record";
import { useNow } from "./ui/dashboard/updated-ago";
import { ErrorNotice } from "./ui/error-notice";
import { SearchInput } from "./ui/search-input";
import { Skeleton } from "./ui/skeleton";
import { cn } from "./ui/utils";

/** A list summary as a card shows it; a server that predates tile types sketches bars. */
function cardOf(summary: DashboardSummary, mine: boolean): DashboardCardData {
  return {
    id: summary.id,
    title: summary.title,
    tileTypes: summary.tileTypes ?? Array.from({ length: summary.tileCount }, () => "bar"),
    updatedAt: summary.updatedAt,
    mine,
    shared: mine ? summary.shared === true : true,
  };
}

/** The end user's own dashboards and those others shared in their tenant, as one list. */
function useLibraryDashboards() {
  const { client } = useEmbed();
  const [state, setState] = useState<{
    readonly dashboards: readonly DashboardCardData[] | null;
    readonly error: string | null;
  }>({ dashboards: null, error: null });
  const [reloads, setReloads] = useState(0);
  useEffect(() => {
    let live = true;
    Promise.all([client.listDashboards("mine"), client.listDashboards("shared")]).then(
      ([mine, shared]) =>
        live &&
        setState({
          dashboards: [
            ...mine.map((summary) => cardOf(summary, true)),
            ...shared.filter((summary) => !summary.mine).map((summary) => cardOf(summary, false)),
          ],
          error: null,
        }),
      (cause: unknown) => live && setState({ dashboards: null, error: (cause as Error).message }),
    );
    return () => {
      live = false;
    };
  }, [client, reloads]);
  const reload = useCallback(() => {
    setState({ dashboards: null, error: null });
    setReloads((count) => count + 1);
  }, []);
  return { ...state, reload };
}

/**
 * The end user's dashboards, and those shared in their tenant (decision 0015
 * §7, the Library), as the app's Dashboards page shows a member's: cards under
 * Mine and Shared with me, search, New, and each card's menu to rename,
 * share, duplicate or delete. Picking one calls `onOpen`; the host renders
 * `<Dashboard id>` for it, as it does for a new one or a copy.
 */
export function DashboardLibrary({
  onOpen,
  onChat,
  className,
}: {
  readonly onOpen: (dashboardId: string) => void;
  /** Back to the chat, offered when there are no dashboards yet. */
  readonly onChat?: () => void;
  readonly className?: string;
}) {
  const list = useLibraryDashboards();
  return (
    <section
      aria-label="Dashboards"
      className={cn("@container flex min-h-0 flex-col gap-4 overflow-y-auto p-4", className)}
    >
      {list.error ? <ErrorNotice message={list.error} onRetry={list.reload} /> : null}
      {list.dashboards ? (
        <LibraryList dashboards={list.dashboards} onOpen={onOpen} {...(onChat ? { onChat } : {})} />
      ) : list.error ? null : (
        <ul aria-hidden className="grid grid-cols-1 gap-4 @min-[520px]:grid-cols-2">
          {[0, 1].map((card) => (
            <li key={card}>
              <Skeleton className="h-[200px] w-full rounded-xl" />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function LibraryList({
  dashboards: loaded,
  onOpen,
  onChat,
}: {
  dashboards: readonly DashboardCardData[];
  onOpen: (dashboardId: string) => void;
  onChat?: () => void;
}) {
  const { client, onEvent } = useEmbed();
  const now = useNow();
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const api: DashboardCardApi<DashboardCardData> = {
    rename: (id, title) =>
      asCardResult(async () => {
        const latest = await client.getDashboard(id);
        const saved = await client.saveDashboard(
          id,
          { ...latest.document, title },
          latest.revision,
        );
        return { title: saved.title, updatedAt: saved.updatedAt };
      }),
    remove: (id) => asCardResult(() => client.deleteDashboard(id)),
    share: (id, shared) =>
      asCardResult(async () => ({ shared: await client.shareDashboard(id, shared) })),
    duplicate: (id) =>
      asCardResult(async () => {
        const copy = await client.duplicateDashboard(id);
        onEvent({ type: "dashboardSaved", dashboardId: copy.id, revision: copy.revision });
        return copy;
      }),
  };
  const { dashboards, errors, rename, remove, share, duplicate } = useDashboardCardActions(
    loaded,
    api,
  );

  async function create() {
    setCreating(true);
    setError(null);
    try {
      const created = await client.createDashboard(blankDashboard());
      onEvent({ type: "dashboardSaved", dashboardId: created.id, revision: created.revision });
      onOpen(created.id);
    } catch (cause) {
      setError((cause as Error).message);
      setCreating(false);
    }
  }

  async function copy(id: string) {
    const copied = await duplicate(id);
    if (copied) onOpen(copied);
  }

  return (
    <>
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <SearchInput
            aria-label="Search dashboards"
            placeholder="Search dashboards"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="h-8"
          />
        </div>
        <Button
          size="sm"
          onClick={() => void create()}
          disabled={creating}
          // Visible as "New": the panel already says these are dashboards.
          aria-label={creating ? undefined : "New dashboard"}
        >
          <Plus aria-hidden="true" />
          {creating ? "Creating…" : "New"}
        </Button>
      </div>
      {error ? <ErrorNotice message={error} /> : null}
      <DashboardCollection
        dashboards={dashboards}
        query={query}
        canEdit
        creating={creating}
        onCreate={() => void create()}
        {...(onChat
          ? {
              emptyAction: (
                <button type="button" className="text-foreground underline" onClick={onChat}>
                  Open chat
                </button>
              ),
            }
          : {})}
        newHint="or ask the assistant to build one"
        gridClassName="grid-cols-1 @min-[520px]:grid-cols-2 @min-[960px]:grid-cols-3"
        renderCard={(dashboard) => (
          <DashboardCard
            dashboard={dashboard}
            meta={[tileCountLabel(dashboard.tileTypes), editedLabel(dashboard.updatedAt, now)].join(
              " · ",
            )}
            sharing={dashboard.mine ? (dashboard.shared ? "Shared" : null) : "Shared by a teammate"}
            link={({ className, children }) => (
              <button type="button" className={className} onClick={() => onOpen(dashboard.id)}>
                {children}
              </button>
            )}
            error={errors[dashboard.id] ?? null}
            actions={
              <DashboardCardMenu
                dashboard={dashboard}
                canDelete={dashboard.mine}
                onRename={(title) => void rename(dashboard.id, title)}
                onShare={(shared) => void share(dashboard.id, shared)}
                onDuplicate={() => void copy(dashboard.id)}
                onDelete={() => void remove(dashboard.id)}
              />
            }
          />
        )}
      />
    </>
  );
}
