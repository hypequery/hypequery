"use client";
import { useState, type ReactNode } from "react";
import {
  RiChatNewLine as NewChat,
  RiDeleteBinLine as Trash,
  RiEdit2Line as Rename,
  RiMoreLine as More,
} from "@remixicon/react";
import { Button, IconButton } from "./button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./dialog";
import { Input } from "./input";
import { MenuItem } from "./menu-item";
import { Popover, PopoverContent, PopoverTrigger } from "./popover";
import { SearchInput } from "./search-input";
import { Skeleton } from "./skeleton";
import { groupThreads } from "./thread-groups";
import { cn } from "./utils";
import { ErrorNotice } from "./error-notice";

/** How long a deleted chat takes to leave the list. */
const ROW_OUT_MS = 200;

export type ThreadListEntry = {
  readonly id: string;
  readonly title: string;
  readonly lastActivityAt: string;
  /** A tag under the title, e.g. the draft a chat's change went to. */
  readonly tag?: string | null;
};

const messageOf = (cause: unknown, fallback: string) =>
  cause instanceof Error && cause.message ? cause.message : fallback;

function ThreadRow({
  thread,
  active,
  onSelect,
  onRename,
  onDelete,
  onGone,
  deleteNote,
}: {
  thread: ThreadListEntry;
  active: boolean;
  onSelect: () => void;
  onRename: ((title: string) => Promise<void>) | undefined;
  onDelete: (() => Promise<void>) | undefined;
  onGone: () => void;
  deleteNote: string | undefined;
}) {
  const [menu, setMenu] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [title, setTitle] = useState(thread.title);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  /** Deleted: the row fades and closes up before it leaves the list. */
  const [leaving, setLeaving] = useState(false);

  const rename = async () => {
    setRenaming(false);
    const next = title.trim();
    if (!onRename || !next || next === thread.title) return setTitle(thread.title);
    setError(null);
    try {
      await onRename(next);
    } catch (cause) {
      setTitle(thread.title);
      setError(messageOf(cause, "Could not rename the chat."));
    }
  };
  const remove = async () => {
    if (!onDelete) return;
    setDeleting(true);
    setError(null);
    try {
      await onDelete();
    } catch (cause) {
      setDeleting(false);
      return setError(messageOf(cause, "Could not delete the chat."));
    }
    setDeleting(false);
    setConfirming(false);
    setLeaving(true);
    window.setTimeout(onGone, ROW_OUT_MS);
  };

  if (renaming)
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
            value={title}
            maxLength={200}
            onChange={(event) => setTitle(event.target.value)}
            onBlur={() => void rename()}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                setTitle(thread.title);
                setRenaming(false);
              }
            }}
            className="h-8 text-base"
          />
        </form>
      </li>
    );
  const actions = Boolean(onRename || onDelete);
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
            "flex h-auto min-h-8 w-full flex-col items-start gap-0.5 rounded-md py-1.5 pl-3 text-left text-base font-medium",
            actions ? "pr-8" : "pr-3",
            active
              ? "bg-accent-soft text-foreground"
              : "text-muted-foreground hover:bg-accent-soft hover:text-foreground",
          )}
        >
          <span className="w-full truncate">{thread.title}</span>
          {thread.tag ? (
            <span className="inline-flex max-w-full items-center gap-1 rounded bg-draft-soft px-1.5 py-px font-mono text-xs font-normal text-draft">
              <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-draft" />
              <span className="truncate">{thread.tag}</span>
            </span>
          ) : null}
        </Button>
        {actions ? (
          <Popover open={menu} onOpenChange={setMenu}>
            <PopoverTrigger asChild>
              <IconButton
                type="button"
                variant="ghost"
                tooltip="Chat options"
                aria-label={`Options for ${thread.title}`}
                className={cn(
                  "absolute right-1 top-1 size-6 text-text-dim hover:text-foreground",
                  menu || active
                    ? "opacity-100"
                    : "opacity-0 focus-visible:opacity-100 group-hover:opacity-100",
                )}
              >
                <More />
              </IconButton>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-40 rounded-lg p-1">
              {onRename ? (
                <MenuItem
                  onClick={() => {
                    setMenu(false);
                    setRenaming(true);
                  }}
                >
                  <Rename aria-hidden />
                  Rename
                </MenuItem>
              ) : null}
              {onDelete ? (
                <MenuItem
                  destructive
                  onClick={() => {
                    setMenu(false);
                    setConfirming(true);
                  }}
                >
                  <Trash aria-hidden />
                  Delete
                </MenuItem>
              ) : null}
            </PopoverContent>
          </Popover>
        ) : null}
        <Dialog open={confirming} onOpenChange={setConfirming}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Delete chat</DialogTitle>
              <DialogDescription>
                Delete &ldquo;{thread.title}&rdquo;? This can&apos;t be undone.
                {deleteNote ? ` ${deleteNote}` : ""}
              </DialogDescription>
            </DialogHeader>
            {error ? <ErrorNotice message={error} /> : null}
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={deleting}
                onClick={() => setConfirming(false)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="destructive"
                size="sm"
                loading={deleting}
                loadingText="Deleting…"
                onClick={() => void remove()}
              >
                Delete
              </Button>
            </div>
          </DialogContent>
        </Dialog>
        {error && !confirming ? <ErrorNotice message={error} className="px-3 pb-1" /> : null}
      </div>
    </li>
  );
}

/**
 * Recent chats by day (Today, Yesterday, …) with search, a new-chat button
 * and each chat's options. The app's chat sidebar and the embed both use it.
 * Host-agnostic: the caller loads the threads and says what selecting,
 * starting, renaming and deleting one do.
 */
export function ThreadList({
  threads,
  error,
  activeId,
  onSelect,
  onNew,
  onRename,
  onDelete,
  deleteNote,
  empty = "Your chats appear here.",
  footer,
  children,
  className,
}: {
  /** Null while loading. */
  readonly threads: readonly ThreadListEntry[] | null;
  readonly error?: string | null;
  readonly activeId: string | null;
  readonly onSelect: (id: string) => void;
  readonly onNew: () => void;
  /** Without it, chats can't be renamed. Rejects with a message to show. */
  readonly onRename?: (id: string, title: string) => Promise<void>;
  /** Without it, chats can't be deleted. Rejects with a message to show. */
  readonly onDelete?: (id: string) => Promise<void>;
  /** Said after "This can't be undone." when confirming a delete. */
  readonly deleteNote?: string;
  /** Shown when there are no chats yet. */
  readonly empty?: string;
  /** A line under the list, e.g. how long chats are kept. */
  readonly footer?: string;
  /** Links under the new-chat button, e.g. the app's Dashboards. */
  readonly children?: ReactNode;
  readonly className?: string;
}) {
  const [search, setSearch] = useState("");
  /** Deleted here: hidden once their row has left, before the caller reloads. */
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const shown = threads?.filter((thread) => !gone.has(thread.id)) ?? null;
  const sections = shown ? groupThreads(shown, search) : [];
  return (
    <nav
      aria-label="Chats"
      className={cn("flex h-full min-h-0 flex-col gap-2.5 px-3 py-3", className)}
    >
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
      {children}
      <SearchInput
        aria-label="Search chats"
        placeholder="Search chats"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
        className="h-8"
      />
      <div className="min-h-0 flex-1 overflow-y-auto">
        {threads === null && !error ? (
          <ul aria-hidden className="space-y-2 px-3 py-1">
            {Array.from({ length: 4 }, (_, index) => (
              <li key={index}>
                <Skeleton className={index % 2 ? "h-3 w-28" : "h-3 w-20"} />
              </li>
            ))}
          </ul>
        ) : null}
        {error ? <ErrorNotice message={error} className="px-3 py-2" /> : null}
        {shown && !sections.length ? (
          <p className="px-3 py-3 text-base text-muted-foreground">
            {search.trim() ? "No chats match." : empty}
          </p>
        ) : null}
        {sections.map((section) => (
          <section key={section.group} aria-label={section.group} className="mb-2">
            <h3 className="px-3 pb-1 pt-2 text-xs font-medium text-text-dim">{section.group}</h3>
            <ul className="space-y-0.5">
              {section.threads.map((thread) => (
                <ThreadRow
                  key={thread.id}
                  thread={thread}
                  active={thread.id === activeId}
                  onSelect={() => onSelect(thread.id)}
                  onRename={onRename ? (title) => onRename(thread.id, title) : undefined}
                  onDelete={onDelete ? () => onDelete(thread.id) : undefined}
                  onGone={() => setGone((current) => new Set(current).add(thread.id))}
                  deleteNote={deleteNote}
                />
              ))}
            </ul>
          </section>
        ))}
      </div>
      {footer ? (
        <p className="shrink-0 border-t border-border px-3 pt-2.5 text-xs leading-relaxed text-text-dim">
          {footer}
        </p>
      ) : null}
    </nav>
  );
}
