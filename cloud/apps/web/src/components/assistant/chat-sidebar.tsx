"use client";
import Link from "next/link";
import { useState } from "react";
import { RiChatNewLine as NewChat, RiDashboardLine as Dashboards } from "@remixicon/react";
import { ThreadRow, type ThreadListItem } from "@/components/assistant/chat-thread-row";
import { Button } from "@/components/ui/button";
import { ErrorNotice } from "@/components/ui/error-notice";
import { ResizableSidebar } from "@/components/ui/resizable-sidebar";
import { SearchInput } from "@/components/ui/search-input";
import { Skeleton } from "@/components/ui/skeleton";
import { groupThreads } from "@/lib/assistant/thread-groups";
import { useHydrated } from "@/lib/client/browser-state";
import { errorMessage } from "@/lib/client/error-message";
import { requestJson } from "@/lib/client/fetch";
import { useServerSeeded } from "@/lib/client/use-server-seeded";
import { CHAT_SIDEBAR_KEY } from "@/lib/client/workspace-sidebars";
import { DASHBOARDS_HREF } from "@/lib/dashboards/routes";
import { plural } from "@/lib/text/format";
import { cn } from "@/lib/utils";

/** Chats a page of the list holds; the server pages by the same size (THREAD_PAGE_SIZE). */
const THREAD_PAGE_SIZE = 30;

const LOAD_FAILED = "Could not load your chats.";

type ThreadList = { readonly threads: readonly ThreadListItem[]; readonly hasMore: boolean };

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
  chatDays,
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
  /** How many days an unused chat is kept, when the page could read it. */
  chatDays?: number;
  onSelect: (id: string) => void;
  onNew: () => void;
  onDeletedActive: () => void;
}) {
  // How many chats to show: one page, and another with each "Show more". Reloads keep it.
  const [limit, setLimit] = useState(THREAD_PAGE_SIZE);
  // What the page loaded stands for the list until something changes; a failed
  // reload keeps the list it had.
  const list = useServerSeeded<ThreadList>(
    `${refreshKey}:${limit}`,
    initialThreads ? { value: { threads: initialThreads, hasMore: initialHasMore } } : undefined,
    async (signal) =>
      chats
        ? requestJson<ThreadList>(
            `/api/assistant/threads?limit=${limit}`,
            { signal },
            { fallback: LOAD_FAILED },
          )
        : { threads: [], hasMore: false },
    (failure) => errorMessage(failure, LOAD_FAILED),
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
              Private to you.
              {chatDays ? ` Chats unused for ${plural(chatDays, "day")} are deleted.` : null}
            </p>
          </>
        ) : null}
      </nav>
    </ResizableSidebar>
  );
}
