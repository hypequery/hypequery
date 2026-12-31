"use client";

import { useSyncExternalStore } from "react";

import { PLACEHOLDER_APP_ORIGIN } from "@/lib/endpoints/placeholder-origin";

// Client-only values read through useSyncExternalStore, so server rendering and
// hydration see the fallback and the client re-renders with the real value.

const LOCAL_STORAGE_EVENT = "hypequery:local-storage";

function subscribeNever() {
  return () => {};
}

function subscribeToLocalStorage(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener(LOCAL_STORAGE_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(LOCAL_STORAGE_EVENT, onChange);
  };
}

export function useHydrated() {
  return useSyncExternalStore(
    subscribeNever,
    () => true,
    () => false,
  );
}

/** The browser origin, or null before hydration. */
export function useWindowOrigin() {
  return useSyncExternalStore(
    subscribeNever,
    () => window.location.origin,
    () => null,
  );
}

/** The address this instance is open at, for commands and URLs a member copies. */
export function useAppOrigin(): string {
  return useWindowOrigin() ?? PLACEHOLDER_APP_ORIGIN;
}

function subscribeToTheme(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributeFilter: ["data-theme"] });
  return () => observer.disconnect();
}

/** The colour theme the page is drawn in, following every change to it. */
export function useResolvedTheme(): "light" | "dark" {
  return useSyncExternalStore(
    subscribeToTheme,
    () => (document.documentElement.dataset.theme === "dark" ? "dark" : "light"),
    () => "light",
  );
}

/** A localStorage value, or null before hydration or when unset. */
export function useLocalStorageItem(key: string) {
  return useSyncExternalStore(
    subscribeToLocalStorage,
    () => window.localStorage.getItem(key),
    () => null,
  );
}

export function setLocalStorageItem(key: string, value: string) {
  window.localStorage.setItem(key, value);
  window.dispatchEvent(new Event(LOCAL_STORAGE_EVENT));
}
