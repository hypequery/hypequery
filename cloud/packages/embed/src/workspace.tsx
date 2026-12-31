import { useCallback, useMemo, useState } from "react";
import {
  RiArrowLeftLine as Back,
  RiChatNewLine as NewChat,
  RiCloseLine as Close,
  RiDashboardLine as DashboardsIcon,
  RiMenuLine as Menu,
} from "@remixicon/react";
import { Dashboard } from "./embed-dashboard";
import { DashboardLibrary } from "./library";
import { EmbedChat, type EmbedChatProps } from "./components";
import { useChatThreads } from "./hooks";
import { AnswerSourceProvider, useAnswerSource, type AnswerSource } from "./ui/answer-card";
import { Button, IconButton } from "./ui/button";
import { ThreadList } from "./ui/thread-list";
import { cn } from "./ui/utils";

export interface EmbedWorkspaceProps extends Omit<
  EmbedChatProps,
  "threadId" | "onThread" | "dashboardId" | "onOpenDashboard"
> {
  /**
   * The open thread, to keep it in the host's URL (decision 0015 §8: React
   * takes commands as controlled props). Leave it out to let the workspace
   * keep track. Changing it opens that thread; null, a new chat.
   */
  readonly threadId?: string | null;
  /** The person opened or started a thread; null for a new, empty chat. */
  readonly onThreadChange?: (threadId: string | null) => void;
  /** Off to hide the thread list, e.g. when the host has its own. */
  readonly threads?: boolean;
  /**
   * The dashboard open in the panel. Changing it opens that dashboard; null
   * closes the panel.
   */
  readonly dashboardId?: string | null;
  /** The person opened or closed a dashboard. */
  readonly onDashboardChange?: (dashboardId: string | null) => void;
  /** Off to leave dashboards out: no panel, no library button. */
  readonly dashboards?: boolean;
  /** A link to a dashboard in the host's product, for "Copy link" once it's shared. */
  readonly dashboardUrl?: (dashboardId: string) => string;
}

type Panel = { readonly kind: "library" } | { readonly kind: "dashboard"; readonly id: string };

const iconButton = "size-7 text-muted-foreground";

/**
 * Answers inside the workspace open the dashboard they were added to beside
 * the chat, as in the app's chat. Without dashboards (`onOpen` null)
 * they aren't offered.
 */
function OpenAddedDashboards({
  onOpen,
  children,
}: {
  onOpen: ((dashboardId: string) => void) | null;
  children: React.ReactNode;
}) {
  const parent = useAnswerSource();
  const source = useMemo<AnswerSource>(() => {
    const { addToDashboard, ...rest } = parent;
    if (!addToDashboard) return parent;
    return onOpen ? { ...rest, addToDashboard: { ...addToDashboard, onOpen } } : rest;
  }, [parent, onOpen]);
  return <AnswerSourceProvider source={source}>{children}</AnswerSourceProvider>;
}

/**
 * The embedded chat with its recent threads and dashboards (decision 0015
 * §8). Threads: a sidebar when the embed is wide (720px or more, measured on
 * the embed, not the page), a drawer behind a "Chats" button when narrow.
 * Dashboards: a panel beside the chat from 900px, or the whole surface with a
 * way back to the chat below that. The assistant's dashboard changes reload
 * the open one; an answer's menu adds it to the open dashboard.
 */
export function EmbedWorkspace({
  threadId,
  onThreadChange,
  threads: showThreads = true,
  dashboardId,
  onDashboardChange,
  dashboards,
  dashboardUrl,
  onDashboard,
  ask,
  ...chat
}: EmbedWorkspaceProps) {
  const controlledDashboardId = dashboardId;
  const showDashboards = dashboards ?? true;
  const dashboardLink = dashboardUrl;
  const dashboardChanged = (id: string | null) => {
    onDashboardChange?.(id);
  };
  // The host's question is sent once, by whichever chat is open when it comes.
  const [asked, setAsked] = useState<number | string | null>(null);
  // The same thread state a host gets to compose its own layout.
  const threads = useChatThreads({
    ...(threadId !== undefined ? { threadId } : {}),
    ...(onThreadChange ? { onThreadChange } : {}),
  });
  const [drawer, setDrawer] = useState(false);

  const [panel, setPanel] = useState<Panel | null>(() =>
    controlledDashboardId ? { kind: "dashboard", id: controlledDashboardId } : null,
  );
  const [hostDashboard, setHostDashboard] = useState(controlledDashboardId);
  if (controlledDashboardId !== undefined && controlledDashboardId !== hostDashboard) {
    setHostDashboard(controlledDashboardId);
    setPanel(controlledDashboardId ? { kind: "dashboard", id: controlledDashboardId } : null);
  }
  // Bumped when the open dashboard changes elsewhere (the assistant, a pin).
  const [refresh, setRefresh] = useState(0);
  const [libraryKey, setLibraryKey] = useState(0);
  const openId = panel?.kind === "dashboard" ? panel.id : null;

  const showPanel = (next: Panel | null) => {
    setPanel(next);
    const id = next?.kind === "dashboard" ? next.id : null;
    if (id !== openId) dashboardChanged(id);
  };
  const select = (id: string | null) => {
    setDrawer(false);
    threads.select(id);
  };
  // An answer added to a dashboard: open it, or reload it if it's open already.
  const onAdded = useCallback(
    (id: string) => {
      setRefresh((count) => count + 1);
      setLibraryKey((count) => count + 1);
      setPanel({ kind: "dashboard", id });
      if (id !== openId) onDashboardChange?.(id);
    },
    [openId, onDashboardChange],
  );

  const title = threads.title;
  const threadList = (
    <ThreadList
      {...threads.listProps}
      onSelect={select}
      onNew={() => select(null)}
      footer={
        threads.retentionDays === null
          ? "Private to you."
          : `Private to you. Chats unused for ${threads.retentionDays} ${threads.retentionDays === 1 ? "day" : "days"} are deleted.`
      }
    />
  );
  // With the panel open, the thread sidebar waits for more room.
  const sidebarFrom = panel ? "@min-[1200px]:flex" : "@min-[720px]:flex";
  const menuUntil = panel ? "@min-[1200px]:hidden" : "@min-[720px]:hidden";

  return (
    <div data-slot="embed-workspace" className="@container flex h-full min-h-0 flex-1">
      {showThreads ? (
        <aside
          aria-label="Recent chats"
          className={cn("hidden w-60 shrink-0 border-r border-border bg-bg-alt", sidebarFrom)}
        >
          {threadList}
        </aside>
      ) : null}
      <div
        className={cn(
          "relative min-h-0 min-w-0 flex-1 flex-col",
          panel ? "hidden @min-[900px]:flex" : "flex",
        )}
      >
        {showThreads || showDashboards ? (
          <div className="flex shrink-0 items-center gap-1 border-b border-border px-2 py-1.5">
            {showThreads ? (
              <IconButton
                type="button"
                variant="ghost"
                tooltip="Chats"
                aria-expanded={drawer}
                onClick={() => setDrawer(true)}
                className={cn(iconButton, menuUntil)}
              >
                <Menu aria-hidden />
              </IconButton>
            ) : null}
            <span className="min-w-0 flex-1 truncate px-1 text-base font-medium">{title}</span>
            {showDashboards ? (
              <IconButton
                type="button"
                variant="ghost"
                tooltip="Dashboards"
                aria-pressed={panel !== null}
                onClick={() => showPanel(panel ? null : { kind: "library" })}
                className={cn(iconButton, panel && "bg-accent-soft text-foreground")}
              >
                <DashboardsIcon aria-hidden />
              </IconButton>
            ) : null}
            {showThreads ? (
              <IconButton
                type="button"
                variant="ghost"
                tooltip="New chat"
                onClick={() => select(null)}
                className={cn(iconButton, menuUntil)}
              >
                <NewChat aria-hidden />
              </IconButton>
            ) : null}
          </div>
        ) : null}
        <OpenAddedDashboards onOpen={showDashboards ? onAdded : null}>
          <EmbedChat
            key={threads.chatKey}
            {...chat}
            {...(ask && ask.id !== asked ? { ask, onAsked: setAsked } : {})}
            {...threads.chatProps}
            {...(showDashboards
              ? {
                  dashboardId: openId,
                  onOpenDashboard: (id: string) => showPanel({ kind: "dashboard", id }),
                }
              : {})}
            onDashboard={(change) => {
              if (change.dashboardId === openId) setRefresh((count) => count + 1);
              setLibraryKey((count) => count + 1);
              onDashboard?.(change);
            }}
          />
        </OpenAddedDashboards>
        {showThreads && drawer ? (
          <div className={cn("absolute inset-0 z-20 flex", menuUntil)}>
            <div
              role="dialog"
              aria-label="Recent chats"
              className="relative flex w-72 max-w-[85%] flex-col border-r border-border bg-card shadow-lg"
              onKeyDown={(event) => {
                if (event.key === "Escape") setDrawer(false);
              }}
            >
              <IconButton
                type="button"
                variant="ghost"
                tooltip="Close chats"
                onClick={() => setDrawer(false)}
                className="absolute right-2 top-3.5 size-6 text-muted-foreground"
              >
                <Close aria-hidden />
              </IconButton>
              <div className="min-h-0 flex-1 pr-7">{threadList}</div>
            </div>
            <button
              type="button"
              aria-label="Close chats"
              tabIndex={-1}
              className="flex-1 bg-black/20"
              onClick={() => setDrawer(false)}
            />
          </div>
        ) : null}
      </div>
      {showDashboards && panel ? (
        <section
          aria-label="Dashboard panel"
          className="flex min-h-0 w-full min-w-0 flex-col border-border bg-bg-alt @min-[900px]:w-[55%] @min-[900px]:shrink-0 @min-[900px]:border-l"
        >
          <div className="flex shrink-0 items-center gap-1 border-b border-border bg-background px-2 py-1.5">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => showPanel(null)}
              className="h-7 gap-1 px-1.5 font-normal text-muted-foreground @min-[900px]:hidden"
            >
              <Back aria-hidden />
              Chat
            </Button>
            {panel.kind === "dashboard" ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => showPanel({ kind: "library" })}
                className="h-7 gap-1 px-1.5 font-normal text-muted-foreground"
              >
                <DashboardsIcon aria-hidden />
                All dashboards
              </Button>
            ) : (
              <span className="px-1.5 text-base font-medium">Dashboards</span>
            )}
            <IconButton
              type="button"
              variant="ghost"
              tooltip="Close dashboards"
              onClick={() => showPanel(null)}
              className={cn(iconButton, "ml-auto hidden @min-[900px]:inline-flex")}
            >
              <Close aria-hidden />
            </IconButton>
          </div>
          {panel.kind === "dashboard" ? (
            <Dashboard
              key={panel.id}
              id={panel.id}
              refresh={refresh}
              onDuplicate={(id) => showPanel({ kind: "dashboard", id })}
              {...(dashboardLink ? { shareUrl: dashboardLink } : {})}
              className="flex-1"
            />
          ) : (
            <DashboardLibrary
              key={libraryKey}
              onOpen={(id) => showPanel({ kind: "dashboard", id })}
              onChat={() => showPanel(null)}
              className="flex-1"
            />
          )}
        </section>
      ) : null}
    </div>
  );
}
