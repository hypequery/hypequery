"use client";
import { useState } from "react";
import {
  RiDeleteBinLine as Trash,
  RiEdit2Line as Rename,
  RiPushpinLine as Pin,
  RiUnpinLine as Unpin,
} from "@remixicon/react";
import { ActionMenuItem, MoreActionsMenu } from "@/components/ui/action-menu";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { ErrorNotice } from "@/components/ui/error-notice";
import { Input } from "@/components/ui/input";
import { errorMessage } from "@/lib/client/error-message";
import { requestJson, withJson } from "@/lib/client/fetch";
import { cn } from "@/lib/utils";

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
 * Each error belongs to what failed: a rename's or a pin's shows under the row
 * until the next action, a delete's in its dialog.
 */
type RowState =
  | { readonly kind: "idle"; readonly error?: string }
  | { readonly kind: "renaming"; readonly title: string }
  | { readonly kind: "saving"; readonly title: string }
  | { readonly kind: "confirming"; readonly error?: string }
  | { readonly kind: "deleting" }
  | { readonly kind: "leaving" };

/** One chat in the sidebar's list, with its menu: pin, rename and delete. */
export function ThreadRow({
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
  const change = (body: { pinned: boolean } | { title: string }, fallback: string) =>
    requestJson(url, withJson("PATCH", body), { fallback });
  const togglePin = async () => {
    const fallback = pinned ? "Could not unpin this chat." : "Could not pin this chat.";
    try {
      await change({ pinned: !pinned }, fallback);
      setState({ kind: "idle" });
      onChanged();
    } catch (failure) {
      setState({ kind: "idle", error: errorMessage(failure, fallback) });
    }
  };
  const rename = async () => {
    // Enter submits and the box then blurs: only the first saves.
    if (state.kind !== "renaming") return;
    const next = state.title.trim();
    if (!next || next === thread.title) return setState({ kind: "idle" });
    setState({ kind: "saving", title: next });
    const fallback = "Could not rename the chat.";
    try {
      await change({ title: next }, fallback);
      setState({ kind: "idle" });
      onChanged();
    } catch (failure) {
      // A refused name isn't kept: the row shows the chat's own title again.
      setState({ kind: "idle", error: errorMessage(failure, fallback) });
    }
  };
  const remove = async () => {
    if (state.kind !== "confirming") return;
    setState({ kind: "deleting" });
    const fallback = "Could not delete the chat.";
    try {
      await requestJson(url, { method: "DELETE" }, { fallback });
    } catch (failure) {
      return setState({ kind: "confirming", error: errorMessage(failure, fallback) });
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
          error={state.kind === "confirming" ? state.error : null}
          confirmLabel="Delete"
          pendingLabel="Deleting…"
          destructive
          pending={deleting}
          onConfirm={() => void remove()}
          onCancel={() => setState({ kind: "idle" })}
        />
        {state.kind === "idle" && state.error ? (
          <ErrorNotice message={state.error} className="px-3 pb-1" />
        ) : null}
      </div>
    </li>
  );
}
