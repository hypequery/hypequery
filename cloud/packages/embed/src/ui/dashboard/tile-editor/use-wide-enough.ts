"use client";

import { useLayoutEffect, useRef, useState } from "react";

/** Whether an element is at least `rem` wide, kept up as it resizes; false until it is measured. */
export function useWideEnough<T extends HTMLElement>(rem: number) {
  const ref = useRef<T>(null);
  const [wide, setWide] = useState(false);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    // offsetWidth, not the drawn width: a dialog is scaled while it opens.
    const measure = () => {
      const root = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      setWide(node.offsetWidth >= rem * root);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [rem]);
  return { ref, wide };
}
