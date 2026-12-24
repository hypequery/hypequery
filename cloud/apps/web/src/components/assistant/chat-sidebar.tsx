"use client";
import Link from "next/link";
import { useState } from "react";
import {
  RiChatNewLine as NewChat,
  RiDashboardLine as Dashboards,
  RiDeleteBinLine as Trash,
  RiEdit2Line as Rename,
  RiPushpinLine as Pin,
  RiUnpinLine as Unpin,
} from "@remixicon/react";
import { ActionMenuItem, MoreActionsMenu } from "@/components/ui/action-menu";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { ResizableSidebar } from "@/components/ui/resizable-sidebar";
import { SearchInput } from "@/components/ui/search-input";
import { Skeleton } from "@/components/ui/skeleton";
import { groupThreads } from "@/lib/assistant/thread-groups";
import { useHydrated } from "@/lib/client/browser-state";
import { DASHBOARDS_HREF } from "@/lib/dashboards/routes";
import { CHAT_SIDEBAR_KEY } from "@/lib/client/workspace-sidebars";
import { cn } from "@/lib/utils";
import { useServerSeeded } from "@/lib/client/use-server-seeded";

/** Chats a page of the list holds; the server pages by the same size (THREAD_PAGE_SIZE). */
const THREAD_PAGE_SIZE = 30;
import { errorOf } from "@/lib/semantic-draft/client/fetch";
import { ErrorNotice } from "@/components/ui/error-notice";

/** How long a deleted chat takes to leave the list. */
const ROW_OUT_MS = 200;

export type ThreadListItem = {
  readonly id: string;
  readonly title: string;
  readonly lastActivityAt: string;
  /** When the member pinned it; null or absent when not pinned. */
  readonly pinnedAt?: string | null;
  readonly handoffDraft: { readonly id: string; readonly name: string } | null;
};

/**
 * A row is doing one thing at a time: renaming (then saving the name),
 * confirming a delete (then deleting, then leaving the list), or nothing.
 * Each error belongs to what failed: a rename's shows under the row until the
 * next action, a delete's in its dialog.
 */
type RowState =
  | { readonly kind: "idle"; readonly renameError?: string }
  | { readonly kind: "renaming"; readonly title: string }
  | { readonly kind: "saving"; readonly title: string }
  | { readonly kind: "confirming"; readonly deleteError?: string }
  | { readonly kind: "deleting" }
  | { readonly kind: "leaving" };

function ThreadRow({
  thread,
  active,
  onSelect,
  onChanged,
  onDeleted,
}: {
  thread: ThreadListItem;
  active: boolean;
  onSelect: () => void;
  onChanged: () => void;
  onDeleted: () => void;
}) {
  const [state, setState] = useState<RowState>({ kind: "idle" });
  const url = `/api/assistant/threads/${encodeURIComponent(thread.id)}`;
  const pinned = Boolean(thread.pinnedAt);
  const togglePin = async () => {
    try {
      const response = await fetch(url, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pinned: !pinned }),
      });
      if (!response.ok)
        throw new Error(
          await errorOf(
            response,
            pinned ? "Could not unpin this chat." : "Could not pin this chat.",
          ),
        );
      onChanged();
    } catch (error) {
      setState({
        kind: "idle",
        renameError: error instanceof Error ? error.message : "Could not pin this chat.",
      });
    }
  };
  const rename = async () => {
    // Enter submits and the box then blurs: only the first saves.
    if (state.kind !== "renaming") return;
    const next = state.title.trim();
    if (!next || next === thread.title) return setState({ kind: "idle" });
    setState({ kind: "saving", title: next });
    try {
      const response = await fetch(url, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: next }),
      });
      // A refused name isn't kept: the row shows the chat's own title again.
      setState(
        response.ok
          ? { kind: "idle" }
          : { kind: "idle", renameError: await errorOf(response, "Could not rename the chat.") },
      );
      if (response.ok) onChanged();
    } catch {
      setState({ kind: "idle", renameError: "Could not rename the chat." });
    }
  };
  const remove = async () => {
    if (state.kind !== "confirming") return;
    setState({ kind: "deleting" });
    try {
      const response = await fetch(url, { method: "DELETE" });
      if (!response.ok)
        return setState({
          kind: "confirming",
          deleteError: await errorOf(response, "Could not delete the chat."),
        });
    } catch {
      return setState({ kind: "confirming", deleteError: "Could not delete the chat." });
    }
    setState({ kind: "leaving" });
    window.setTimeout(onDeleted, ROW_OUT_MS);
  };
  /** Deleted: the row fades and closes up before it leaves the list. */
  const leaving = state.kind === "leaving";
  const deleting = state.kind === "deleting";
  const shownTitle = state.kind === "saving" ? state.title : thread.title;

  if (state.kind === "renaming")
    return (
      <li className="px-1 py-0.5">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void rename();
          }}
        >
          <Input
            autoFocus
            aria-label="Chat name"
            value={state.title}
            maxLength={200}
            onChange={(event) => setState({ kind: "renaming", title: event.target.value })}
            onBlur={() => void rename()}
            onKeyDown={(event) => {
              if (event.key === "Escape") setState({ kind: "idle" });
            }}
            className="h-8 text-base"
          />
        </form>
      </li>
    );
  return (
    <li
      aria-hidden={leaving || undefined}
      className={cn(
        "group relative grid transition-[grid-template-rows,opacity,transform] ease-out motion-reduce:transition-none",
        leaving ? "pointer-events-none grid-rows-[0fr] translate-x-2 opacity-0" : "grid-rows-[1fr]",
      )}
      style={{ transitionDuration: `${ROW_OUT_MS}ms` }}
    >
      <div className="relative min-h-0 overflow-hidden">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-current={active ? "true" : undefined}
          onClick={onSelect}
          className={cn(
            "flex h-auto min-h-8 w-full flex-col items-start gap-0.5 rounded-md py-1.5 pl-3 pr-8 text-left text-base font-medium",
            active
              ? "bg-accent-soft text-foreground"
              : "text-muted-foreground hover:bg-accent-soft hover:text-foreground",
          )}
        >
          <span className="w-full truncate">{shownTitle}</span>
          {thread.handoffDraft ? (
            <span className="inline-flex max-w-full items-center gap-1 rounded bg-draft-soft px-1.5 py-px font-mono text-xs font-normal text-draft">
              <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-draft" />
              <span className="truncate">{thread.handoffDraft.name}</span>
            </span>
          ) : null}
        </Button>
        <MoreActionsMenu
          label={`Options for ${thread.title}`}
          tooltip="Chat options"
          align="start"
          width="w-40"
          triggerClassName={(open) =>
            cn(
              "absolute right-1 top-1 size-6 text-text-dim hover:text-foreground",
              open || active
                ? "opacity-100"
                : "opacity-0 focus-visible:opacity-100 group-hover:opacity-100",
            )
          }
        >
          <ActionMenuItem onSelect={() => void togglePin()}>
            {pinned ? <Unpin /> : <Pin />}
            {pinned ? "Unpin" : "Pin"}
          </ActionMenuItem>
          <ActionMenuItem onSelect={() => setState({ kind: "renaming", title: thread.title })}>
            <Rename />
            Rename
          </ActionMenuItem>
          <ActionMenuItem destructive onSelect={() => setState({ kind: "confirming" })}>
            <Trash />
            Delete
          </ActionMenuItem>
        </MoreActionsMenu>
        <ConfirmDialog
          open={state.kind === "confirming" || deleting}
          title="Delete chat"
          description={
            <>
              Delete &ldquo;{thread.title}&rdquo;? This can&apos;t be undone. Drafts it started are
              kept.
            </>
          }
          error={state.kind === "confirming" ? state.deleteError : null}
          confirmLabel="Delete"
          pendingLabel="Deleting…"
          destructive
          pending={deleting}
          onConfirm={() => void remove()}
          onCancel={() => setState({ kind: "idle" })}
        />
        {state.kind === "idle" && state.renameError ? (
          <ErrorNotice message={state.renameError} className="px-3 pb-1" />
        ) : null}
      </div>
    </li>
  );
}

/**
 * The chat route's sidebar (design "the app · Chat route"): new chat, the
 * project's dashboards, search, and the member's Published chats by
 * recency, tagged with the draft a change went to. Collapses and resizes like
 * the Data Model sidebar; the header toggle controls it.
 */
export function ChatSidebar({
  activeId,
  dashboardsActive = false,
  chats = true,
  refreshKey,
  initialThreads,
  initialHasMore = false,
  onSelect,
  onNew,
  onDeletedActive,
}: {
  activeId: string | null;
  /** The Dashboards landing or a dashboard is open beside the sidebar. */
  dashboardsActive?: boolean;
  /**
   * The project has a Production chat to list. A code-managed one has none,
   * so the sidebar holds only its Dashboards link.
   */
  chats?: boolean;
  /** Changes whenever a chat was created, answered or renamed. */
  refreshKey: number;
  /** The chats as the page loaded them: shown at once, and fetched again only after a change. */
  initialThreads?: readonly ThreadListItem[];
  /** More chats exist than the page loaded. */
  initialHasMore?: boolean;
  onSelect: (id: string) => void;
  onNew: () => void;
  onDeletedActive: () => void;
}) {
  // What the page loaded stands for the list until something changes; a failed
  // reload keeps the list it had.
  // How many chats to show: one page, and another with each "Show more". Reloads keep it.
  const [limit, setLimit] = useState(THREAD_PAGE_SIZE);
  const list = useServerSeeded<{
    readonly threads: readonly ThreadListItem[];
    readonly hasMore: boolean;
  }>(
    `${refreshKey}:${limit}`,
    initialThreads ? { value: { threads: initialThreads, hasMore: initialHasMore } } : undefined,
    async (signal) => {
      if (!chats) return { threads: [], hasMore: false };
      const response = await fetch(`/api/assistant/threads?limit=${limit}`, { signal });
      if (!response.ok) throw new Error(await errorOf(response, "Could not load your chats."));
      return (await response.json()) as { threads: ThreadListItem[]; hasMore: boolean };
    },
    (failure) => (failure instanceof Error ? failure.message : "Could not load your chats."),
  );
  const { error } = list;
  const threads = list.value?.threads ?? null;
  const hasMore = list.value?.hasMore ?? false;
  const [search, setSearch] = useState("");

  // Sections go by local time, which the server can't know: the rows wait for the browser.
  const listed = useHydrated() ? threads : null;
  const sections = listed ? groupThreads(listed, search) : [];
  const reload = list.refresh;

  return (
    <ResizableSidebar storageKey={CHAT_SIDEBAR_KEY} label="Chats">
      <nav aria-label="Chats" className="flex h-full min-h-0 flex-col gap-2.5 px-3 py-3">
        {chats ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 w-full justify-start gap-2 text-base"
            onClick={onNew}
          >
            <NewChat />
            New chat
          </Button>
        ) : null}
        <Button
          asChild
          variant="ghost"
          size="sm"
          className={cn(
            "h-8 w-full justify-start gap-2 text-base",
            chats && "-mt-1",
            dashboardsActive
              ? "bg-accent-soft font-semibold text-foreground"
              : "text-muted-foreground hover:bg-accent-soft hover:text-foreground",
          )}
        >
          <Link href={DASHBOARDS_HREF} aria-current={dashboardsActive ? "page" : undefined}>
            <Dashboards aria-hidden="true" />
            Dashboards
          </Link>
        </Button>
        {chats ? (
          <>
            <SearchInput
              aria-label="Search chats"
              placeholder="Search chats"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              className="h-8"
            />
            <div className="min-h-0 flex-1 overflow-y-auto">
              {listed === null && !error ? (
                <ul aria-hidden className="space-y-2 px-3 py-1">
                  {Array.from({ length: 4 }, (_, index) => (
                    <li key={index}>
                      <Skeleton className={index % 2 ? "h-3 w-28" : "h-3 w-20"} />
                    </li>
                  ))}
                </ul>
              ) : null}
              {error ? (
                <ErrorNotice message={error} onRetry={reload} className="px-3 py-2" />
              ) : null}
              {listed && !sections.length ? (
                <p className="px-3 py-3 text-base text-muted-foreground">
                  {search.trim() ? "No chats match." : "Your chats on Production appear here."}
                </p>
              ) : null}
              {sections.map((section) => (
                <section key={section.group} aria-label={section.group} className="mb-2">
                  <h3 className="px-3 pb-1 pt-2 text-xs font-medium text-text-dim">
                    {section.group}
                  </h3>
                  <ul className="space-y-0.5">
                    {section.threads.map((thread) => (
                      <ThreadRow
                        key={thread.id}
                        thread={thread}
                        active={thread.id === activeId}
                        onSelect={() => onSelect(thread.id)}
                        onChanged={reload}
                        onDeleted={() => {
                          list.set((current) => ({
                            hasMore: current?.hasMore ?? false,
                            threads: (current?.threads ?? []).filter(
                              (item) => item.id !== thread.id,
                            ),
                          }));
                          if (thread.id === activeId) onDeletedActive();
                        }}
                      />
                    ))}
                  </ul>
                </section>
              ))}
              {listed && hasMore && !search.trim() ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="ml-1 h-8 text-muted-foreground"
                  onClick={() => setLimit((current) => current + THREAD_PAGE_SIZE)}
                >
                  Show more
                </Button>
              ) : null}
            </div>
            <p className="shrink-0 border-t border-border px-3 pt-2.5 text-xs leading-relaxed text-text-dim">
              Private to you. Chats unused for 90 days are deleted.
            </p>
          </>
        ) : null}
      </nav>
    </ResizableSidebar>
  );
}
