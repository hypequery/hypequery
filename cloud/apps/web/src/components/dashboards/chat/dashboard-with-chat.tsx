"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, type ComponentProps, type MouseEvent } from "react";
import { RiChat1Line as MessageSquare, RiCloseLine as Close } from "@remixicon/react";
import { Button, IconButton } from "@/components/ui/button";
import { ErrorNotice } from "@/components/ui/error-notice";
import { PaneHeader } from "@/components/ui/pane-header";
import { DashboardView } from "@/components/dashboards/page/dashboard-view";
import { DashboardThemeScope } from "@/components/dashboards/theme/dashboard-theme-scope";
import { PublishedConversation } from "@/components/assistant/published/published-conversation";
import type { PublishedChatData } from "@/lib/assistant/published-chat-props";
import { readDashboardView } from "@/lib/dashboards/client";
import {
  CHAT_THREADS_CHANGED,
  chatHref,
  dashboardChatHref,
  dashboardHref,
} from "@/lib/dashboards/routes";
import { UUID } from "@/lib/id-patterns";
import type { DashboardThemeInput } from "@/lib/dashboards/theme";
import { cn } from "@/lib/utils";

/** A plain click, which the page handles itself; others (new tab, new window) follow the link. */
const plainClick = (event: MouseEvent) =>
  event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

/**
 * A dashboard on its own page, with "Edit with chat", the way Claude
 * opens an artifact beside its conversation. Editing with chat slides the
 * dashboard's own chat in on the left while the dashboard stays where it is,
 * already loaded, on the right. The address becomes the chat's
 * (`/chat?thread=…&dashboard=…`), which the chat route draws the same way,
 * so a reload or a shared link opens this view, and Back closes the chat
 * without loading anything.
 */
export function DashboardWithChat({
  theme,
  chat,
  chatData = null,
  ...view
}: Omit<ComponentProps<typeof DashboardView>, "headerActions" | "chatHref"> & {
  /** The project's dashboard theme; the built-in palette when absent. */
  theme?: DashboardThemeInput | null;
  /** The project has a Production chat (not code-managed). */
  chat: boolean;
  /** What the chat needs to open in place; without it, Edit with chat goes to the chat route. */
  chatData?: PublishedChatData | null;
}) {
  // Only the owner edits with chat; a dashboard shared by someone else is read-only.
  const editable = chat && view.canEdit && view.initial.mine;
  const id = view.initial.id;
  const pathname = usePathname();
  const search = useSearchParams();
  // The chat is open while the address is the chat's, set here without a navigation.
  const editing = Boolean(editable && chatData) && pathname === "/chat";
  const urlThread = search.get("thread");
  const threadId = urlThread && UUID.test(urlThread) ? urlThread : null;
  // Whether this page pushed the chat's address, so closing can go Back instead.
  const pushed = useRef(false);
  useEffect(() => {
    // Closed some other way (Back, a link): there is nothing of ours to go back over.
    if (!editing) pushed.current = false;
  }, [editing]);
  // The dashboard as the chat last changed it; the server's until then.
  const [live, setLive] = useState<{ dashboard: typeof view.initial; revision: number } | null>(
    null,
  );
  const initial = live?.dashboard ?? view.initial;
  // The chat that last changed the dashboard, which may be one started here.
  const href = dashboardChatHref(initial);

  // The chat changed the dashboard and the new version didn't load.
  const [failed, setFailed] = useState<{
    readonly message: string;
    readonly revision: number | null;
  } | null>(null);
  const latestRead = useRef(0);

  const openChat = (event: MouseEvent) => {
    if (!chatData || !plainClick(event)) return;
    event.preventDefault();
    pushed.current = true;
    window.history.pushState(null, "", href);
  };
  const closeChat = () => {
    if (pushed.current) {
      pushed.current = false;
      window.history.back();
    } else window.history.pushState(null, "", dashboardHref(id));
  };
  const reload = (revision: number | null) => {
    const read = ++latestRead.current;
    void readDashboardView(id).then((result) => {
      // Only the latest read says whether the page is behind the chat.
      if (read === latestRead.current)
        setFailed(result.ok ? null : { message: result.message, revision });
      if (!result.ok) return;
      const dashboard = result.value.dashboard;
      // Reads can land out of order: one older than what is shown is dropped.
      setLive((current) =>
        dashboard.revision < (current?.dashboard ?? view.initial).revision
          ? current
          : { dashboard, revision: revision ?? dashboard.revision },
      );
    });
  };

  return (
    <DashboardThemeScope theme={theme} page>
      <div className="flex min-h-0 flex-1">
        {editing && chatData ? (
          <section
            aria-label="Chat"
            // Slides in from the left, the dashboard staying put; no motion if reduced.
            className="flex min-h-0 min-w-0 flex-1 flex-col duration-200 animate-in fade-in-0 slide-in-from-left-8 motion-reduce:animate-none"
          >
            <PaneHeader>
              <MessageSquare aria-hidden className="size-4 text-muted-foreground" />
              {/* The dashboard's own header beside it carries the title. */}
              <span className="min-w-0 flex-1 truncate text-base font-semibold">Chat</span>
              <IconButton
                type="button"
                variant="ghost"
                tooltip="Close chat"
                aria-label="Close chat"
                className="size-8 [&_svg]:size-4"
                onClick={closeChat}
              >
                <Close aria-hidden />
              </IconButton>
            </PaneHeader>
            <PublishedConversation
              {...chatData}
              welcome={null}
              threadId={threadId}
              onThread={(thread) => {
                // A new chat keeps its own address, with the dashboard beside it.
                window.history.replaceState(null, "", chatHref(thread, id));
                window.dispatchEvent(new Event(CHAT_THREADS_CHANGED));
              }}
              onHandoff={() => window.dispatchEvent(new Event(CHAT_THREADS_CHANGED))}
              hostDashboard={{ id, onChange: reload }}
            />
          </section>
        ) : null}
        <div
          className={cn(
            "flex min-h-0 min-w-0 flex-col overflow-y-auto",
            editing
              ? "border-l border-border max-lg:hidden lg:w-[min(58%,1100px)] lg:shrink-0"
              : "flex-1",
          )}
        >
          {failed ? (
            <ErrorNotice
              message={`This dashboard changed, but the latest version didn't load. ${failed.message}`}
              onRetry={() => reload(failed.revision)}
              className="border-b border-border px-4 py-2"
            />
          ) : null}
          <DashboardView
            {...view}
            // The chat saves new revisions; the view reads each in place, so an
            // open tile editor and edits still saving aren't thrown away.
            initial={initial}
            {...(live ? { revision: live.revision } : {})}
            {...(editable ? { chatHref: href } : {})}
            headerActions={
              editable && !editing ? (
                <Button asChild size="sm">
                  {/* Prefetched whole, for opening in a new tab or without the chat's data. */}
                  <Link href={href} prefetch={!chatData} onClick={openChat}>
                    <MessageSquare aria-hidden="true" />
                    Edit with chat
                  </Link>
                </Button>
              ) : undefined
            }
          />
        </div>
      </div>
    </DashboardThemeScope>
  );
}
