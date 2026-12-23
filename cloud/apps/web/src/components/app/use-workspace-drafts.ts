"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { WorkspaceDraftOption } from "./workspace-selection";

/** Keeps the shell selection fresh without replacing it during a transient request failure. */
export function useWorkspaceDrafts(
  initialDrafts: WorkspaceDraftOption[],
  initialPublished: boolean,
) {
  const [drafts, setDrafts] = useState(initialDrafts);
  const initialSignature = JSON.stringify(initialDrafts);
  const [previousDrafts, setPreviousDrafts] = useState(initialSignature);
  if (previousDrafts !== initialSignature) {
    setPreviousDrafts(initialSignature);
    setDrafts(initialDrafts);
  }
  const [published, setPublished] = useState(initialPublished);
  const [previousPublished, setPreviousPublished] = useState(initialPublished);
  if (previousPublished !== initialPublished) {
    setPreviousPublished(initialPublished);
    setPublished(initialPublished);
  }
  const activeRequest = useRef<AbortController | null>(null);
  const refresh = useCallback(async () => {
    activeRequest.current?.abort();
    const controller = new AbortController();
    activeRequest.current = controller;
    try {
      const [draftResponse, versionResponse] = await Promise.all([
        fetch("/api/drafts", { cache: "no-store", signal: controller.signal }),
        fetch("/api/deployments/versions?limit=1", {
          cache: "no-store",
          signal: controller.signal,
        }),
      ]);
      if (controller.signal.aborted) return;
      if (draftResponse.ok) {
        const result = await draftResponse.json();
        if (!controller.signal.aborted) setDrafts(result.drafts);
      }
      if (versionResponse.ok) {
        const result = await versionResponse.json();
        if (!controller.signal.aborted) setPublished(result.currentVersion != null);
      }
    } catch {
      /* Retain the last successful list during transient refreshes. */
    }
  }, []);
  useEffect(() => {
    const onRefresh = () => void refresh();
    window.addEventListener("focus", onRefresh);
    window.addEventListener("hypequery:drafts-refresh", onRefresh);
    window.addEventListener("hypequery:navigation-refresh", onRefresh);
    return () => {
      activeRequest.current?.abort();
      window.removeEventListener("focus", onRefresh);
      window.removeEventListener("hypequery:drafts-refresh", onRefresh);
      window.removeEventListener("hypequery:navigation-refresh", onRefresh);
    };
  }, [refresh]);

  return { drafts, setDrafts, published, refresh };
}
