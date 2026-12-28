"use client";

import Link from "next/link";
import { useState } from "react";
import { ActionMenu, ActionMenuItem, MoreActionsMenu } from "@/components/ui/action-menu";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { InboxItem, InboxTrace } from "@/lib/assistant/inbox-items";
import { relativeDate } from "@/lib/text/relative-date";
import { cn } from "@/lib/utils";
import { InboxAnswer } from "./inbox-answer";
import {
  itemDraftHref,
  itemName,
  itemText,
  REPLIES,
  statusLine,
  type InboxReply,
} from "./inbox-item";

/** The table's columns on wide screens: Type, Answer, Detail, From, Status, Actions. */
export const INBOX_COLUMNS =
  "lg:grid-cols-[minmax(7rem,9rem)_minmax(14rem,1.2fr)_minmax(18rem,2fr)_minmax(8rem,12rem)_minmax(9rem,14rem)_minmax(9rem,auto)]";

/** Where the item stands; a draft it waits in links to that draft. */
function Status({ item, open }: { item: InboxItem; open: boolean }) {
  const status = statusLine(item) ?? "Open";
  const href = itemDraftHref(item);
  return (
    <>
      {href ? (
        <Link href={href} className="text-foreground underline-offset-2 hover:underline">
          {status}
        </Link>
      ) : (
        status
      )}
      {!open && item.closedAt ? (
        <>
          {" "}
          · <time dateTime={item.closedAt}>{relativeDate(item.closedAt)}</time>
        </>
      ) : null}
    </>
  );
}

/** One item: what it is, what it says, who sent it, where it stands and what to do about it. */
export function InboxRow({
  item,
  open,
  codeManaged,
  disabled,
  busy,
  onStartDraft,
  onClose,
}: {
  item: InboxItem;
  open: boolean;
  codeManaged: boolean;
  disabled: boolean;
  busy: boolean;
  onStartDraft: () => void;
  onClose: (action: InboxReply["action"]) => void;
}) {
  const name = itemName(item);
  // One primary action: the draft it waits in, a new draft when it names a change, or Dismiss.
  // A code-managed project's fixes ship from its repository: the item is copied out instead.
  const draftHref = itemDraftHref(item);
  // Every row is someone's ask, so closing it is a reply: Start a draft when there is something
  // to fix (not on a code-managed project, which ships from its repository), otherwise Close.
  const primary: "start-draft" | "close" =
    !codeManaged && item.draftSeed && item.status !== "inDraft" ? "start-draft" : "close";
  const replies = REPLIES[item.source];
  // A plain request is its own words: they name it, and there is no detail besides.
  const heading = item.title ?? (item.kind === "request" ? item.words : null) ?? "An answer";
  const words = item.words && heading !== item.words ? item.words : null;
  const quoted = words ? (item.source === "feedback" ? `“${words}”` : words) : null;
  const question = item.question && item.question !== heading ? item.question : null;
  // A thumb or a flag with no words, and nothing proposed: say so, rather than leave a gap.
  const silent = !quoted && !item.fix && item.kind !== "request";
  const when = <time dateTime={item.createdAt}>{relativeDate(item.createdAt)}</time>;
  return (
    <li
      data-kind={item.kind}
      data-status={item.status}
      className={cn("grid gap-x-6 gap-y-1 px-4 py-3 lg:items-start", INBOX_COLUMNS)}
    >
      <div>
        <span className="inline-flex whitespace-nowrap rounded-md bg-bg-alt px-1.5 py-0.5 text-xs text-muted-foreground">
          {name}
        </span>
      </div>
      <div className="min-w-0 space-y-0.5">
        <p className="break-words font-medium">
          {heading}
          {item.step ? (
            <span className="font-normal text-muted-foreground"> · {item.step}</span>
          ) : null}
        </p>
        {question ? (
          <p title={question} className="line-clamp-2 break-words text-sm text-muted-foreground">
            They asked “{question}”
          </p>
        ) : null}
        {item.answer ? <InboxAnswer id={item.id} label={name} /> : null}
      </div>
      <div className="min-w-0 space-y-0.5">
        {quoted ? (
          <p title={quoted} className="line-clamp-2 break-words">
            {quoted}
          </p>
        ) : silent ? (
          <p className="text-muted-foreground">No comment</p>
        ) : null}
        {item.fix ? (
          <p title={item.fix} className="line-clamp-2 break-words text-muted-foreground">
            Proposed: {item.fix}
          </p>
        ) : null}
        {item.cause ? (
          <p title={item.cause} className="line-clamp-1 break-words text-sm text-muted-foreground">
            Cause: {item.cause}
          </p>
        ) : null}
        {item.change ? (
          <p title={item.change} className="line-clamp-1 break-words text-sm text-muted-foreground">
            In the draft: {item.change}
          </p>
        ) : null}
        {item.trace ? <AttachedTrace trace={item.trace} /> : null}
      </div>
      {/* Narrow screens: one quiet line for who, when and where it stands. */}
      <p className="text-sm text-muted-foreground lg:hidden">
        {item.from}
        {item.thumbsDown ? " · thumbs down" : ""} · {when} · <Status item={item} open={open} />
      </p>
      <div className="hidden text-sm text-muted-foreground lg:block">
        <p className="text-foreground">{item.from}</p>
        <p>
          {item.thumbsDown ? "Thumbs down · " : ""}
          {when}
        </p>
      </div>
      <p className="hidden text-sm text-muted-foreground lg:block">
        <Status item={item} open={open} />
      </p>
      <div className="flex items-center gap-1 lg:justify-end">
        {open ? (
          <>
            {primary === "start-draft" ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                loading={busy}
                disabled={disabled}
                onClick={onStartDraft}
              >
                Start a draft
              </Button>
            ) : (
              <CloseButton
                label={name}
                replies={replies}
                busy={busy}
                disabled={disabled}
                onClose={onClose}
              />
            )}
            {primary === "start-draft" || draftHref || codeManaged ? (
              <MoreActionsMenu label={`Options for ${name}`} tooltip="Options" width="w-52">
                {draftHref ? <ActionMenuItem href={draftHref}>Open draft</ActionMenuItem> : null}
                {codeManaged ? <CopyItem text={itemText(item)} /> : null}
                {primary === "start-draft"
                  ? replies.map((reply) => (
                      <ActionMenuItem
                        key={reply.action}
                        disabled={disabled}
                        onSelect={() => onClose(reply.action)}
                      >
                        Close: {reply.label.toLowerCase()}
                      </ActionMenuItem>
                    ))
                  : null}
              </MoreActionsMenu>
            ) : null}
          </>
        ) : null}
      </div>
    </li>
  );
}

/** "Close", with the reply to send: the answer is right or won't change; done or won't do. */
function CloseButton({
  label,
  replies,
  busy,
  disabled,
  onClose,
}: {
  label: string;
  replies: readonly InboxReply[];
  busy: boolean;
  disabled: boolean;
  onClose: (action: InboxReply["action"]) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          size="sm"
          variant="outline"
          loading={busy}
          disabled={disabled}
          aria-label={`Close ${label}`}
        >
          Close
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-52 rounded-lg p-1">
        <ActionMenu label={`Close ${label}`}>
          {replies.map((reply) => (
            <ActionMenuItem
              key={reply.action}
              onSelect={() => {
                setOpen(false);
                onClose(reply.action);
              }}
            >
              {reply.label}
            </ActionMenuItem>
          ))}
        </ActionMenu>
      </PopoverContent>
    </Popover>
  );
}

/** Copy as text, in the ⋯ menu of a code-managed project's item. */
function CopyItem({ text }: { text: string }) {
  return (
    <ActionMenuItem onSelect={() => void navigator.clipboard?.writeText(text).catch(() => {})}>
      Copy as text
    </ActionMenuItem>
  );
}

/** The projected trace a correction sent to the team carries: the question and how it was read. */
function AttachedTrace({ trace }: { trace: InboxTrace }) {
  return (
    <details data-slot="attached-trace" className="text-sm text-muted-foreground">
      <summary className="cursor-pointer select-none hover:text-foreground">Trace attached</summary>
      {trace.question ? <p className="mt-1">“{trace.question}”</p> : null}
      {trace.parts.length ? (
        <ul className="mt-1 flex flex-wrap gap-1">
          {trace.parts.map((part) => (
            <li
              key={part.id}
              className={cn(
                "rounded-full border px-2",
                part.id === trace.partId ? "border-destructive" : "border-border",
              )}
            >
              {part.label}
              {part.state === "plain" ? "" : ` · ${part.state.replace("-", " ")}`}
            </li>
          ))}
        </ul>
      ) : null}
      {trace.summary ? <p className="mt-1">{trace.summary}</p> : null}
    </details>
  );
}
