"use client";
import { useEffect, useState } from "react";

/** The nearest ancestor that scrolls, e.g. the chat's message area; null for the page. */
function scrollParent(element: HTMLElement): HTMLElement | null {
  for (let node = element.parentElement; node; node = node.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(node).overflowY)) return node;
  }
  return null;
}

/**
 * Whether an element is within reach of the viewport. By default it stays
 * true once reached: a long chat only queries the cards a reader is about to
 * see. `live` keeps watching, so a dashboard re-runs only the tiles on screen
 * when a filter changes, and the rest when they scroll back.
 */
export function useNearViewport(
  element: HTMLElement | null,
  { live = false }: { readonly live?: boolean } = {},
) {
  const [near, setNear] = useState(
    // Without IntersectionObserver (tests, old browsers) every card is near.
    typeof IntersectionObserver === "undefined",
  );
  const latched = near && !live;
  useEffect(() => {
    if (latched || !element || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        if (!entry) return;
        setNear(entry.isIntersecting);
        if (entry.isIntersecting && !live) observer.disconnect();
      },
      // The chat scrolls inside its own area: measure against it, so cards
      // start loading a little before they scroll in.
      {
        root: scrollParent(element),
        rootMargin: "300px 0px",
      },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [element, latched, live]);
  return near;
}
