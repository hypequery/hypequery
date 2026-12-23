"use client";
import { useEffect, useState } from "react";
import { draftErrorMessage } from "../../../lib/semantic-draft/client/fetch";
import type { MeasurePreview } from "../../../lib/semantic-draft/client/measure-editor";

/**
 * Validates the dataset's buffered changes on the server shortly after each
 * edit. `key` is the request body; a stale draft is reloaded, not validated.
 */
export function useDatasetValidation({
  draftId,
  key,
  enabled,
  reload,
}: {
  draftId: string;
  key: string;
  enabled: boolean;
  reload: () => Promise<void>;
}) {
  const [preview, setPreview] = useState<{ key: string; result: MeasurePreview } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void fetch(`/api/drafts/${encodeURIComponent(draftId)}/measures/validate`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: key,
        signal: controller.signal,
      })
        .then(async (response) => {
          const result = (await response.json()) as MeasurePreview;
          if (response.status === 409 && !controller.signal.aborted) await reload();
          if (!controller.signal.aborted)
            setPreview({ key, result: { ...result, ok: response.ok && result.ok } });
        })
        .catch((error) => {
          if (!controller.signal.aborted)
            setPreview({
              key,
              result: {
                ok: false,
                error: draftErrorMessage(
                  error,
                  "Could not validate the dataset changes. Edit again to retry.",
                ),
              },
            });
        });
    }, 350);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [key, enabled, draftId, reload, attempt]);
  return {
    current: preview?.key === key ? preview.result : null,
    retry: () => {
      setPreview(null);
      setAttempt((value) => value + 1);
    },
  };
}
