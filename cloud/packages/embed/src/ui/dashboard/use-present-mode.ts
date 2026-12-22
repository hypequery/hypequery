"use client";

import { useEffect, useRef } from "react";
import type { DashboardLocation } from "./source";

const PARAM = "present";

/**
 * Present mode: the dashboard read-only and alone on the screen, for
 * a wall display or a meeting. It lives in the dashboard's location
 * (`?present=1`), so in the app a link opens straight into it for anyone who
 * may see the dashboard; entering it from the page also asks the browser for
 * full screen.
 */
export function usePresentMode(location: DashboardLocation) {
  const present = new URLSearchParams(location.search).get(PARAM) === "1";
  // The latest location, for the full-screen listener registered once.
  const latest = useRef(location);
  useEffect(() => {
    latest.current = location;
  });

  function write(on: boolean) {
    const next = new URLSearchParams(latest.current.search);
    if (on) next.set(PARAM, "1");
    else next.delete(PARAM);
    latest.current.replace(next.toString());
  }

  // Leaving the browser's full screen (Esc) leaves present mode too, when entering asked for it.
  const fullScreen = useRef(false);
  useEffect(() => {
    const onChange = () => {
      if (window.document.fullscreenElement) return;
      if (fullScreen.current) {
        fullScreen.current = false;
        write(false);
      }
    };
    window.document.addEventListener("fullscreenchange", onChange);
    // `write` reads the latest location through a ref, so this registers once.
    return () => window.document.removeEventListener("fullscreenchange", onChange);
  }, []);

  return {
    present,
    enter: () => {
      write(true);
      void window.document.documentElement
        .requestFullscreen?.()
        .then(() => {
          fullScreen.current = true;
        })
        .catch(() => undefined);
    },
    exit: () => {
      fullScreen.current = false;
      write(false);
      if (window.document.fullscreenElement)
        void window.document.exitFullscreen().catch(() => undefined);
    },
    /** This view's link, opening read-only and alone for anyone who may see the dashboard; none without a page. */
    link: location.href
      ? () => {
          const next = new URLSearchParams(latest.current.search);
          next.set(PARAM, "1");
          return latest.current.href!(next.toString());
        }
      : null,
  };
}
