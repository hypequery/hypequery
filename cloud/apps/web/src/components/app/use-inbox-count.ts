"use client";

import { useEffect, useRef, useState } from "react";
import { INBOX_CHANGED } from "@/components/assistant/inbox/inbox-events";

/**
 * The Inbox's open count: the layout's, then read again on each page change
 * and after an item closes.
 */
export function useInboxCount(pathname: string, initial: number | null) {
  const [count, setCount] = useState(initial);
  // The layout counted on the server (null when it couldn't): the first page shows that.
  const seeded = useRef(true);
  const [changed, setChanged] = useState(0);
  useEffect(() => {
    const bump = () => setChanged((current) => current + 1);
    window.addEventListener(INBOX_CHANGED, bump);
    return () => window.removeEventListener(INBOX_CHANGED, bump);
  }, []);
  useEffect(() => {
    if (seeded.current) {
      seeded.current = false;
      return;
    }
    const controller = new AbortController();
    fetch("/api/assistant/inbox?count=open", { cache: "no-store", signal: controller.signal })
      .then((response) => (response.ok ? response.json() : null))
      .then((body: { open?: unknown } | null) => {
        if (typeof body?.open === "number") setCount(body.open);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [pathname, changed]);
  return count;
}
