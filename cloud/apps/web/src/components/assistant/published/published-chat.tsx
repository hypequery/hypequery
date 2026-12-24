"use client";
import { useSearchParams } from "next/navigation";
import { useCallback, useMemo, useRef, useState } from "react";
import { useChatSidebarActions } from "@/components/app/chat-route-shell";
import { CHAT_THREADS_CHANGED, chatHref as chatUrl } from "@/lib/dashboards/routes";
import { PublishedConversation, type PublishedChatProps } from "./published-conversation";

export type { PublishedDatasetSummary } from "./published-welcome";
export { PublishedCard } from "./published-welcome";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Tells the chat route's sidebar a chat started or changed, so it lists it. */
const threadsChanged = () => window.dispatchEvent(new Event(CHAT_THREADS_CHANGED));

/**
 * Chat on Published (design "Published · Chat"), beside the member's earlier
 * chats in the chat route's sidebar, whose chats it opens in place. The
 * assistant reads what is live and explains it; Published is locked, so a
 * change it is asked for is offered as a draft, which the chat then continues in.
 */
export function PublishedChat({
  threadId = null,
  dashboardId = null,
  traceId = null,
  ...props
}: PublishedChatProps & {
  /** The dashboard to open beside the chat (`?dashboard=`), e.g. from "Edit with chat". */
  dashboardId?: string | null;
  /** An answer's trace to open beside the chat (`?trace=`). */
  traceId?: string | null;
}) {
  const [selected, setSelected] = useState<string | null>(threadId);
  // A new chat remounts the conversation; one that just got its id keeps streaming.
  const [session, setSession] = useState(0);
  const show = useCallback((id: string | null) => {
    setSelected(id);
    setSession((current) => current + 1);
  }, []);
  const openDashboard = useRef<string | null>(dashboardId);
  // The open dashboard and trace ride in the URL, so a reload or a shared link reopens them.
  const openTrace = useRef<string | null>(traceId);
  const open = useCallback(
    (id: string | null) => {
      show(id);
      openDashboard.current = null;
      openTrace.current = null;
      window.history.pushState(null, "", chatUrl(id));
    },
    [show],
  );
  // The chat route's sidebar opens its chats here, in place.
  useChatSidebarActions(
    useMemo(
      () => ({
        onSelect: (id: string) => {
          if (id !== selected) open(id);
        },
        onNew: () => open(null),
        onDeletedActive: () => open(null),
      }),
      [selected, open],
    ),
  );
  // The URL leads: back and forward, and a link to Chat (a new chat), open the
  // chat it names. Pushes and replaces made here already match `selected`.
  const urlThread = useSearchParams().get("thread");
  const urlThreadId = urlThread && UUID.test(urlThread) ? urlThread : null;
  const [seenUrlThreadId, setSeenUrlThreadId] = useState(urlThreadId);
  if (urlThreadId !== seenUrlThreadId) {
    setSeenUrlThreadId(urlThreadId);
    if (urlThreadId !== selected) show(urlThreadId);
  }
  const onDashboardOpen = useCallback((id: string | null) => {
    if (openDashboard.current === id) return;
    openDashboard.current = id;
    const thread = new URLSearchParams(window.location.search).get("thread");
    window.history.replaceState(null, "", chatUrl(thread, id, openTrace.current));
  }, []);
  const onTraceOpen = useCallback((id: string | null) => {
    if (openTrace.current === id) return;
    openTrace.current = id;
    const thread = new URLSearchParams(window.location.search).get("thread");
    window.history.replaceState(null, "", chatUrl(thread, openDashboard.current, id));
  }, []);
  return (
    <PublishedConversation
      key={session}
      {...props}
      threadId={selected}
      welcome={selected === null && session === 0 ? props.welcome : null}
      initialDashboard={session === 0 ? dashboardId : null}
      onDashboardOpen={onDashboardOpen}
      initialTrace={session === 0 ? traceId : null}
      onTraceOpen={onTraceOpen}
      onThread={(id) => {
        if (id !== selected) {
          setSelected(id);
          window.history.replaceState(
            null,
            "",
            chatUrl(id, openDashboard.current, openTrace.current),
          );
        }
        threadsChanged();
      }}
      onHandoff={threadsChanged}
    />
  );
}
