"use client";

import { useSyncExternalStore } from "react";

function subscribe(onChange: () => void) {
  document.addEventListener("visibilitychange", onChange);
  return () => document.removeEventListener("visibilitychange", onChange);
}
const read = () => document.visibilityState === "visible";
const readOnServer = () => false;

/** Whether the tab is being looked at, for polls that pause while it isn't. */
export const useDocumentVisible = () => useSyncExternalStore(subscribe, read, readOnServer);
