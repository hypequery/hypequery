"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { RiInboxLine as InboxIcon } from "@remixicon/react";
import { ActionMenu, ActionMenuItem, MoreActionsMenu } from "@/components/ui/action-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { ErrorNotice } from "@/components/ui/error-notice";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { handOffToDraft, startDraftFromLive } from "@/components/semantic-draft/chat/start-draft";
import type { InboxItem, InboxTrace } from "@/lib/assistant/inbox-items";
import { errorOf } from "@/lib/semantic-draft/client/fetch";
import { cn } from "@/lib/utils";
import { InboxAnswer } from "./inbox-answer";
import { INBOX_CHANGED } from "./inbox-events";

const ENDPOINT = "/api/assistant/inbox";

type View = "open" | "closed";
type Close =
  | { readonly action: "noChange" | "dismissed" }
  | { readonly action: "drafted"; readonly draftId?: string };

const UNITS: readonly [Intl.RelativeTimeFormatUnit, number][] = [
  ["year", 365 * 24 * 60 * 60],
  ["month", 30 * 24 * 60 * 60],
  ["week", 7 * 24 * 60 * 60],
  ["day", 24 * 60 * 60],
  ["hour", 60 * 60],
  ["minute", 60],
];

export function relativeDate(iso: string, now = Date.now()) {
  const seconds = (new Date(iso).getTime() - now) / 1000;
  const format = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  for (const [unit, size] of UNITS) {
    if (Math.abs(seconds) >= size) return format.format(Math.round(seconds / size), unit);
  }
  return "just now";
}

const KIND_LABEL: Record<InboxItem["kind"], string> = {
  flag: "Flag",
  correction: "Correction",
  request: "Request",
};

const keyOf = (item: Pick<InboxItem, "source" | "id">) => `${item.source}:${item.id}`;

/** Where the item stands, in a few words. */
function statusLine(item: InboxItem) {
  const by = item.closedBy ? ` by ${item.closedBy}` : "";
  switch (item.status) {
    case "inDraft":
      return `In draft${item.draft?.name ? ` ${item.draft.name}` : ""}`;
    case "released":
      // No numbered versions.
      return "Fixed and published";
    // The team's reply, which its sender is shown.
    case "noChange":
      return `The answer is right${by}`;
    case "dismissed":
      return `${item.source === "request" ? "Won't do" : "Won't change"}${by}`;
    case "drafted":
      return `Done${by}`;
    default:
      return null;
  }
}

/** Shown on /chat/inbox to a role without `deployment:publish`. */
export function InboxAccessNotice() {
  return (
    <p className="px-4 py-5 text-base text-muted-foreground">
      The Inbox is for Developers and Admins, who maintain the data model: it collects the flags,
      corrections and metric requests your team sends them. Ask an organisation admin if you need
      access.
    </p>
  );
}

/**
 * An item as plain text, for an issue in the repository a code-managed
 * project ships from: what it is, the answer, the words, the proposed change.
 */
export function itemText(item: InboxItem) {
  const name = `${KIND_LABEL[item.kind]}${item.number !== null ? ` #${item.number}` : ""}`;
  return [
    `${name}${item.title ? `: ${item.title}` : ""}${item.step ? ` (${item.step})` : ""}`,
    item.question ? `They asked: “${item.question}”` : null,
    item.words
      ? item.source === "feedback"
        ? `“${item.words}”`
        : item.words
      : item.fix || item.kind === "request"
        ? null
        : "No comment",
    item.fix ? `Proposed: ${item.fix}` : null,
    item.cause ? `Cause: ${item.cause}` : null,
    item.change ? `In the draft: ${item.change}` : null,
    `From ${item.from}${item.thumbsDown ? " (thumbs down)" : ""}, ${item.createdAt.slice(0, 10)}, in the hypequery Inbox.`,
  ]
    .filter(Boolean)
    .join("\n");
}

async function readInbox(view: View, signal?: AbortSignal): Promise<InboxItem[]> {
  const response = await fetch(`${ENDPOINT}?status=${view}`, { cache: "no-store", signal });
  if (!response.ok) throw new Error(await errorOf(response, "Could not load the inbox."));
  return ((await response.json()) as { items: InboxItem[] }).items;
}

/**
 * The Inbox (Developers and Admins): what members and customers sent the
 * team, newest first. Each open item has one primary action, starting a draft
 * when it names a change, and the rest in its menu; closed ones keep the
 * history. Members' chats stay private: an item shows what it carries.
 */
export function InboxList({
  codeManaged = false,
}: {
  /** The project ships from its repository: no app drafts, so items are copied out instead. */
  codeManaged?: boolean;
}) {
  const router = useRouter();
  const [view, setView] = useState<View>("open");
  const [lists, setLists] = useState<Partial<Record<View, readonly InboxItem[]>>>({});
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const items = lists[view] ?? null;

  useEffect(() => {
    const controller = new AbortController();
    readInbox(view, controller.signal).then(
      (next) => setLists((current) => ({ ...current, [view]: next })),
      (failure: unknown) => {
        if (controller.signal.aborted) return;
        setLoadError(failure instanceof Error ? failure.message : "Could not load the inbox.");
      },
    );
    return () => controller.abort();
  }, [view, reload]);

  /** Closes the item; true when it left the open list (closed now, or already by someone else). */
  async function close(item: InboxItem, how: Close) {
    const response = await fetch(ENDPOINT, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ source: item.source, id: item.id, ...how }),
    });
    // 404: someone else already closed it, so it leaves the list either way.
    const gone = response.ok || response.status === 404;
    if (gone) {
      setLists((current) => ({
        open: current.open?.filter((other) => keyOf(other) !== keyOf(item)),
      }));
      window.dispatchEvent(new Event(INBOX_CHANGED));
    }
    if (!response.ok && response.status !== 404)
      throw new Error(await errorOf(response, "Could not update the item. Try again."));
    return gone;
  }

  async function act(item: InboxItem, run: () => Promise<void>) {
    setPending(keyOf(item));
    setActionError(null);
    try {
      await run();
    } catch (failure) {
      setActionError(
        failure instanceof Error ? failure.message : "Could not update the item. Try again.",
      );
    } finally {
      setPending(null);
    }
  }

  /** Starts a draft seeded with the item's text; a feedback item then waits in that draft. */
  const startDraft = (item: InboxItem) =>
    act(item, async () => {
      const draftId = await startDraftFromLive();
      // The draft exists now: it opens even if the item couldn't be closed.
      await close(
        item,
        item.source === "feedback" ? { action: "drafted", draftId } : { action: "drafted" },
      ).catch(() => false);
      router.push(handOffToDraft(draftId, item.draftSeed ?? ""));
    });
  const closeBy = (item: InboxItem, action: "noChange" | "dismissed" | "drafted") =>
    act(item, async () => {
      await close(item, { action } as Close);
    });

  const openCount = lists.open?.length;
  return (
    // The full content width, padded like the Dashboards list.
    <div className="w-full space-y-5 p-4 sm:px-8 sm:py-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-[-0.02em] text-foreground">Inbox</h1>
        <p className="text-base leading-relaxed text-muted-foreground">
          {codeManaged
            ? "Flags, corrections and metric requests from your team and customers. This project ships from its repository: copy an item into an issue, then close it here."
            : "Flags, corrections and metric requests from your team and customers. Start a draft to act on one, or close it."}
        </p>
      </header>
      <Tabs value={view} onValueChange={(next) => setView(next as View)}>
        <TabsList aria-label="Show">
          <TabsTrigger value="open">
            Open
            {openCount ? (
              <span className="ml-1 font-normal text-muted-foreground">{openCount}</span>
            ) : null}
          </TabsTrigger>
          <TabsTrigger value="closed">Closed</TabsTrigger>
        </TabsList>
      </Tabs>
      <div className="flex flex-col gap-3 text-base">
        {loadError ? (
          <ErrorNotice
            message={loadError}
            onRetry={() => {
              setLoadError(null);
              setReload((current) => current + 1);
            }}
          />
        ) : null}
        {actionError ? <ErrorNotice message={actionError} /> : null}
        {items === null && !loadError ? (
          <ul aria-hidden className="space-y-3 rounded-lg border border-border px-4 py-4">
            {Array.from({ length: 3 }, (_, index) => (
              <li key={index}>
                <Skeleton className="h-4 w-2/3" />
              </li>
            ))}
          </ul>
        ) : null}
        {items && !items.length ? (
          view === "open" ? (
            <div
              role="status"
              className="flex flex-col items-center gap-1.5 rounded-lg border border-dashed border-border px-6 py-12 text-center"
            >
              <InboxIcon aria-hidden="true" className="mb-1 size-6 text-text-dim" />
              <p className="font-medium text-foreground">All caught up</p>
              <p className="text-muted-foreground">
                Nothing is waiting for you. When someone flags an answer, sends a correction or asks
                for a metric, it lands here.
              </p>
            </div>
          ) : (
            <p role="status" className="text-muted-foreground">
              Nothing closed yet.
            </p>
          )
        ) : null}
        {items?.length ? (
          <div className="rounded-lg border border-border">
            {/* Wide screens read the rows as a table; narrow ones stack each row. */}
            <div
              aria-hidden="true"
              className={cn(
                "hidden gap-x-6 border-b border-border px-4 py-2 text-xs font-medium text-text-dim lg:grid",
                COLUMNS,
              )}
            >
              <span>Type</span>
              <span>Answer or request</span>
              <span>Detail</span>
              <span>From</span>
              <span>Status</span>
              <span />
            </div>
            <ul
              aria-label={view === "open" ? "Open items" : "Closed items"}
              className="flex flex-col divide-y divide-border"
            >
              {items.map((item) => (
                <InboxRow
                  key={keyOf(item)}
                  item={item}
                  open={view === "open"}
                  codeManaged={codeManaged}
                  disabled={pending !== null}
                  busy={pending === keyOf(item)}
                  onStartDraft={() => void startDraft(item)}
                  onClose={(action) => void closeBy(item, action)}
                />
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** The table's columns on wide screens: Type, Answer, Detail, From, Status, Actions. */
const COLUMNS =
  "lg:grid-cols-[minmax(7rem,9rem)_minmax(14rem,1.2fr)_minmax(18rem,2fr)_minmax(8rem,12rem)_minmax(9rem,14rem)_minmax(9rem,auto)]";

/** Where the item stands; a draft it waits in links to that draft. */
function Status({ item, open }: { item: InboxItem; open: boolean }) {
  const status = statusLine(item) ?? "Open";
  const href =
    item.status === "inDraft" && item.draft?.id
      ? `/chat?draft=${encodeURIComponent(item.draft.id)}`
      : null;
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

function InboxRow({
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
  onClose: (action: "noChange" | "dismissed" | "drafted") => void;
}) {
  const label = KIND_LABEL[item.kind];
  const name = `${label}${item.number !== null ? ` #${item.number}` : ""}`;
  // One primary action: the draft it waits in, a new draft when it names a change, or Dismiss.
  // A code-managed project's fixes ship from its repository: the item is copied out instead.
  const draftHref =
    item.status === "inDraft" && item.draft?.id
      ? `/chat?draft=${encodeURIComponent(item.draft.id)}`
      : null;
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
      className={cn("grid gap-x-6 gap-y-1 px-4 py-3 lg:items-start", COLUMNS)}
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

/** How an item can be closed: a reply its sender is shown ("Reviewed by your team: …"). */
const REPLIES: Record<
  InboxItem["source"],
  readonly { readonly action: "noChange" | "dismissed" | "drafted"; readonly label: string }[]
> = {
  feedback: [
    { action: "noChange", label: "The answer is right" },
    { action: "dismissed", label: "Won't change" },
  ],
  request: [
    { action: "drafted", label: "Done" },
    { action: "dismissed", label: "Won't do" },
  ],
};

/** "Close", with the reply to send: the answer is right or won't change; done or won't do. */
function CloseButton({
  label,
  replies,
  busy,
  disabled,
  onClose,
}: {
  label: string;
  replies: (typeof REPLIES)[InboxItem["source"]];
  busy: boolean;
  disabled: boolean;
  onClose: (action: "noChange" | "dismissed" | "drafted") => void;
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
