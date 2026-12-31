"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { RiInboxLine as InboxIcon } from "@remixicon/react";
import { InfoTip } from "@/components/ui/info-tip";
import { ErrorNotice } from "@/components/ui/error-notice";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { handOffToDraft, startDraftFromLive } from "@/components/semantic-draft/chat/start-draft";
import type { InboxItem } from "@/lib/assistant/inbox-items";
import { useAsyncAction } from "@/lib/client/use-async-action";
import { cn } from "@/lib/utils";
import { itemKey, type InboxReply } from "./inbox-item";
import { INBOX_COLUMNS, InboxRow } from "./inbox-row";
import { useInbox, type InboxView } from "./use-inbox";

/** Shown on /inbox to a role without `deployment:publish`. */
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
  const [view, setView] = useState<InboxView>("open");
  const { items, openCount, error, reload, close } = useInbox(view);
  // One item at a time: the rest wait while one is being closed or drafted.
  const acting = useAsyncAction({ fallback: "Could not update the item. Try again." });

  /** Starts a draft seeded with the item's text; a feedback item then waits in that draft. */
  const startDraft = (item: InboxItem) =>
    acting.run(
      async () => {
        const draftId = await startDraftFromLive();
        // The draft exists now: it opens even if the item couldn't be closed.
        await close(item, "drafted", item.source === "feedback" ? draftId : undefined).catch(
          () => undefined,
        );
        router.push(handOffToDraft(draftId, item.draftSeed ?? ""));
      },
      { key: itemKey(item) },
    );
  const closeBy = (item: InboxItem, action: InboxReply["action"]) =>
    acting.run(() => close(item, action), { key: itemKey(item) });

  return (
    // The full content width, padded like the Dashboards list.
    <div className="w-full space-y-5 p-4 sm:px-8 sm:py-6">
      <header className="flex items-center gap-1.5">
        <h1 className="text-2xl font-semibold tracking-[-0.02em] text-foreground">Inbox</h1>
        <InfoTip about="the inbox">
          {codeManaged
            ? "Flags, corrections and metric requests from your team and customers. This project ships from its repository: copy an item into an issue, then close it here."
            : "Flags, corrections and metric requests from your team and customers. Start a draft to act on one, or close it."}
        </InfoTip>
      </header>
      <Tabs value={view} onValueChange={(next) => setView(next as InboxView)}>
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
        {error ? <ErrorNotice message={error} onRetry={reload} /> : null}
        {acting.error ? <ErrorNotice message={acting.error} /> : null}
        {items === null && !error ? (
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
                INBOX_COLUMNS,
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
                  key={itemKey(item)}
                  item={item}
                  open={view === "open"}
                  codeManaged={codeManaged}
                  disabled={acting.running}
                  busy={acting.isRunning(itemKey(item))}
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
