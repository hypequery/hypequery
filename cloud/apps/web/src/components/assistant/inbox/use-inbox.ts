"use client";

import { useEffect, useState } from "react";
import type { InboxItem } from "@/lib/assistant/inbox-items";
import { errorMessage } from "@/lib/client/error-message";
import { requestJson, RequestError, withJson } from "@/lib/client/fetch";
import { INBOX_CHANGED } from "./inbox-events";
import { itemKey, type InboxReply } from "./inbox-item";

const ENDPOINT = "/api/assistant/inbox";
const LOAD_FAILED = "Could not load the inbox.";

export type InboxView = "open" | "closed";

/** The Inbox's open and closed items, each list read when it is first shown. */
export function useInbox(view: InboxView) {
  const [lists, setLists] = useState<Partial<Record<InboxView, readonly InboxItem[]>>>({});
  // Kept with the list it is about, so the other one never shows it.
  const [failure, setFailure] = useState<{
    readonly view: InboxView;
    readonly message: string;
  } | null>(null);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    requestJson<{ items: InboxItem[] }>(
      `${ENDPOINT}?status=${view}`,
      { signal: controller.signal },
      { fallback: LOAD_FAILED },
    ).then(
      ({ items }) => {
        if (controller.signal.aborted) return;
        setLists((current) => ({ ...current, [view]: items }));
        setFailure(null);
      },
      (cause: unknown) => {
        if (!controller.signal.aborted)
          setFailure({ view, message: errorMessage(cause, LOAD_FAILED) });
      },
    );
    return () => controller.abort();
  }, [view, version]);

  /** Closes the item, which then leaves the open list. Throws when it couldn't be closed. */
  async function close(item: InboxItem, action: InboxReply["action"], draftId?: string) {
    try {
      await requestJson(
        ENDPOINT,
        withJson("PATCH", { source: item.source, id: item.id, action, draftId }),
        { fallback: "Could not update the item. Try again." },
      );
    } catch (cause) {
      // 404: someone else already closed it, so it leaves the list either way.
      if (!(cause instanceof RequestError && cause.status === 404)) throw cause;
    }
    // The closed list is read again when it is next shown.
    setLists((current) => ({
      open: current.open?.filter((other) => itemKey(other) !== itemKey(item)),
    }));
    window.dispatchEvent(new Event(INBOX_CHANGED));
  }

  return {
    items: lists[view] ?? null,
    openCount: lists.open?.length ?? 0,
    error: failure?.view === view ? failure.message : null,
    reload: () => {
      setFailure(null);
      setVersion((current) => current + 1);
    },
    close,
  };
}
