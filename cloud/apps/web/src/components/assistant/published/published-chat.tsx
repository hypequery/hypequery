"use client";
import { useSearchParams } from "next/navigation";
import { useCallback, useMemo, useState } from "react";
import { useChatSidebarActions } from "@/components/app/chat-route-shell";
import { CHAT_THREADS_CHANGED, chatHref as chatUrl } from "@/lib/dashboards/routes";
import { ANSWER_ID, UUID } from "@/lib/id-patterns";
import { PublishedConversation, type PublishedChatProps } from "./published-conversation";

export type { PublishedDatasetSummary } from "./published-welcome";

/** Tells the chat route's sidebar a chat started or changed, so it lists it. */
const threadsChanged = () => window.dispatchEvent(new Event(CHAT_THREADS_CHANGED));

/** What is open beside a chat: it rides in the URL, so a reload, Back or a shared link reopens it. */
type Panes = { readonly dashboardId: string | null; readonly traceId: string | null };
const NO_PANES: Panes = { dashboardId: null, traceId: null };

function panesIn(search: Pick<URLSearchParams, "get">): Panes {
  const matching = (name: string, pattern: RegExp) => {
    const value = search.get(name);
    return value && pattern.test(value) ? value : null;
  };
  return { dashboardId: matching("dashboard", UUID), traceId: matching("trace", ANSWER_ID) };
}

/** Records a pane opening or closing in the URL, leaving the chat and the other pane as they are. */
function replacePane(change: Partial<Panes>) {
  const search = new URLSearchParams(window.location.search);
  const now = { dashboardId: search.get("dashboard"), traceId: search.get("trace") };
  const next = { ...now, ...change };
  if (next.dashboardId === now.dashboardId && next.traceId === now.traceId) return;
  window.history.replaceState(
    null,
    "",
    chatUrl(search.get("thread"), next.dashboardId, next.traceId),
  );
}
const onDashboardOpen = (dashboardId: string | null) => replacePane({ dashboardId });
const onTraceOpen = (traceId: string | null) => replacePane({ traceId });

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
  // What the conversation opens with beside it; from then on it says what changed.
  const [initialPanes, setInitialPanes] = useState<Panes>({ dashboardId, traceId });
  const show = useCallback((id: string | null, panes: Panes) => {
    setSelected(id);
    setInitialPanes(panes);
    setSession((current) => current + 1);
  }, []);
  const open = useCallback(
    (id: string | null) => {
      show(id, NO_PANES);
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
  // chat it names with what was beside it. Pushes and replaces made here already match `selected`.
  const search = useSearchParams();
  const urlThread = search.get("thread");
  const urlThreadId = urlThread && UUID.test(urlThread) ? urlThread : null;
  const [seenUrlThreadId, setSeenUrlThreadId] = useState(urlThreadId);
  if (urlThreadId !== seenUrlThreadId) {
    setSeenUrlThreadId(urlThreadId);
    if (urlThreadId !== selected) show(urlThreadId, panesIn(search));
  }
  return (
    <PublishedConversation
      key={session}
      {...props}
      threadId={selected}
      welcome={selected === null && session === 0 ? props.welcome : null}
      initialDashboard={initialPanes.dashboardId}
      onDashboardOpen={onDashboardOpen}
      initialTrace={initialPanes.traceId}
      onTraceOpen={onTraceOpen}
      onThread={(id) => {
        if (id !== selected) {
          setSelected(id);
          const panes = panesIn(new URLSearchParams(window.location.search));
          window.history.replaceState(null, "", chatUrl(id, panes.dashboardId, panes.traceId));
        }
        threadsChanged();
      }}
      onHandoff={threadsChanged}
    />
  );
}
