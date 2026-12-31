"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ChatSidebar } from "@/components/assistant/chat-sidebar";
import type { ThreadListItem } from "@/components/assistant/chat-thread-row";
import { CHAT_THREADS_CHANGED, chatHref } from "@/lib/dashboards/routes";
import { cn } from "@/lib/utils";

/** What the sidebar's chat actions do while a page handles them itself. */
export type ChatSidebarActions = {
  readonly onSelect: (id: string) => void;
  readonly onNew: () => void;
  readonly onDeletedActive: () => void;
};

const ChatSidebarActionsContext = createContext<
  ((actions: ChatSidebarActions) => () => void) | null
>(null);

/**
 * Production's chat opens chats in place (with the address following), so it
 * takes over the shared sidebar's actions while it is mounted. Without it, as
 * on Dashboards, opening a chat goes to the chat route.
 */
export function useChatSidebarActions(actions: ChatSidebarActions) {
  const register = useContext(ChatSidebarActionsContext);
  useEffect(() => register?.(actions), [register, actions]);
}

/**
 * The chat route (design "the app · Chat route › Dashboards"): one chat
 * sidebar beside Production's chat and the dashboards, so a chat and a
 * dashboard are one click apart. It stays mounted across both, so moving
 * between them neither rebuilds nor reloads it. A draft's chat (`?draft=`), or
 * a chat with nothing published to ask about, has no sidebar.
 */
export function ChatRouteShell({
  chat,
  published = true,
  initialThreads,
  initialHasMore,
  chatDays,
  chats = true,
  children,
}: {
  /** The member can chat here; otherwise the dashboards show without the sidebar. */
  chat: boolean;
  /** Something is published, so Production's chat has chats to list. */
  published?: boolean;
  /** The member's chats as the layout loaded them. */
  initialThreads?: readonly ThreadListItem[];
  /** The member has more chats than the page loaded. */
  initialHasMore?: boolean;
  /** How many days the organisation keeps an unused chat. */
  chatDays?: number;
  /** The project has a Production chat; a code-managed one has none, so no chats are listed. */
  chats?: boolean;
  children: ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const query = useSearchParams();
  const onChat = pathname === "/chat";
  // The open chat leads the address, including a dashboard's chat opened in place.
  const activeId = onChat ? query.get("thread") : null;
  const sidebar = chat && !(onChat && (query.has("draft") || !published));
  const [refreshKey, setRefreshKey] = useState(0);
  useEffect(() => {
    const refresh = () => setRefreshKey((current) => current + 1);
    window.addEventListener(CHAT_THREADS_CHANGED, refresh);
    return () => window.removeEventListener(CHAT_THREADS_CHANGED, refresh);
  }, []);
  const page = useRef<ChatSidebarActions | null>(null);
  const register = useCallback((actions: ChatSidebarActions) => {
    page.current = actions;
    return () => {
      if (page.current === actions) page.current = null;
    };
  }, []);
  return (
    <ChatSidebarActionsContext.Provider value={register}>
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        {chat ? (
          // Hidden rather than unmounted on a draft's chat, so it comes back as it was.
          <div hidden={!sidebar} className={sidebar ? "contents" : undefined}>
            <ChatSidebar
              activeId={activeId}
              dashboardsActive={!onChat}
              chats={chats}
              refreshKey={refreshKey}
              {...(chatDays === undefined ? {} : { chatDays })}
              {...(initialThreads
                ? { initialThreads, initialHasMore: initialHasMore ?? false }
                : {})}
              onSelect={(id) =>
                page.current ? page.current.onSelect(id) : router.push(chatHref(id))
              }
              onNew={() => (page.current ? page.current.onNew() : router.push(chatHref(null)))}
              onDeletedActive={() => page.current?.onDeletedActive()}
            />
          </div>
        ) : null}
        <div
          className={cn(
            "flex min-h-0 min-w-0 flex-1 flex-col",
            // The chat scrolls its own conversation; the dashboards scroll here.
            onChat ? "overflow-hidden" : "overflow-y-auto",
          )}
        >
          {children}
        </div>
      </div>
    </ChatSidebarActionsContext.Provider>
  );
}
