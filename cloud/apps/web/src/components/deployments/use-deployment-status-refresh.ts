"use client";

import { startTransition, useRef, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";

import { usePoll } from "@/lib/client/use-poll";
import type { DeploymentLiveStatus } from "@/lib/deployments/live-status";

export const DEPLOYMENT_STATUS_URL = "/api/deployments/status";
export const STATUS_POLL_IN_PROGRESS_MS = 750;
export const STATUS_POLL_IDLE_MS = 2_500;

function subscribeVisibility(onChange: () => void) {
  document.addEventListener("visibilitychange", onChange);
  return () => document.removeEventListener("visibilitychange", onChange);
}
const isDocumentVisible = () => document.visibilityState === "visible";
const isServerVisible = () => false;

/**
 * Keeps a live deployment view current without re-rendering it on a timer:
 * polls the small status endpoint (faster while something is in progress,
 * paused while the tab is hidden, backing off on errors) and refreshes the
 * route only when the status changes. `rendered` is what the page was
 * rendered with, so a change between the render and the first poll still
 * refreshes.
 */
export function useDeploymentStatusRefresh(rendered: {
  readonly revision: string | null;
  readonly inProgress: boolean;
}) {
  const router = useRouter();
  const visible = useSyncExternalStore(subscribeVisibility, isDocumentVisible, isServerVisible);
  // Survives pauses: coming back to the tab polls at once and refreshes only on a change.
  const seen = useRef<string | null>(null);

  usePoll(
    visible ? "visible" : null,
    async (signal) => {
      const response = await fetch(DEPLOYMENT_STATUS_URL, {
        cache: "no-store",
        headers: { accept: "application/json" },
        signal,
      });
      if (!response.ok) throw new Error("Could not check deployment status.");
      const status = (await response.json()) as DeploymentLiveStatus;
      if (signal.aborted) return null;
      const changed =
        seen.current === null
          ? status.revision !== rendered.revision || status.inProgress !== rendered.inProgress
          : seen.current !== status.token;
      seen.current = status.token;
      if (changed) startTransition(() => router.refresh());
      return status.inProgress ? STATUS_POLL_IN_PROGRESS_MS : STATUS_POLL_IDLE_MS;
    },
    // Never gives up: a failing poll backs off (1 s doubling to 30 s) and keeps trying.
    { retries: Number.POSITIVE_INFINITY, baseDelayMs: 1_000, maxDelayMs: 30_000 },
  );
}
