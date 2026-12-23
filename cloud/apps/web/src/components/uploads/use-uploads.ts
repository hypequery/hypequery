"use client";

import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { trackOnboarding } from "@/components/onboarding/funnel-tracker";
import { errorMessage } from "@/lib/client/error-message";
import { requestJson, withJson } from "@/lib/client/fetch";
import {
  shouldPoll,
  transfersReducer,
  type PresignedPost,
  type UploadChoice,
  type UploadList,
  type UploadedFile,
} from "./upload-state";

const POLL_MS = 2000;

/** The browser's multipart POST to the bucket: the presigned fields, then the file last. */
function sendToBucket(post: PresignedPost, file: File, onProgress: (sent: number) => void) {
  return new Promise<void>((resolve, reject) => {
    const form = new FormData();
    for (const [name, value] of Object.entries(post.fields)) form.append(name, value);
    form.append("file", file);
    const request = new XMLHttpRequest();
    request.open("POST", post.url);
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(Math.round((event.loaded / event.total) * file.size));
    };
    request.onload = () =>
      request.status >= 200 && request.status < 300
        ? resolve()
        : reject(new Error("The file didn't reach storage. Try again."));
    request.onerror = () => reject(new Error("The upload was interrupted. Try again."));
    request.send(form);
  });
}

/**
 * The project's uploaded files. Lists them, polls while any is
 * loading, and uploads, retries and deletes. Funnel events name what
 * happened only, never a file.
 */
export function useUploads() {
  const [list, setList] = useState<UploadList | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [transfers, dispatch] = useReducer(transfersReducer, []);
  const seen = useRef(new Map<string, UploadedFile["status"]>());

  const refresh = useCallback(async () => {
    try {
      const next = await requestJson<UploadList>("/api/uploads");
      // A file seen in flight that has now settled is a funnel event.
      for (const upload of next.uploads) {
        const before = seen.current.get(upload.id);
        if (before && before !== upload.status) {
          if (upload.status === "loaded")
            void trackOnboarding({ step: "clickhouse", event: "upload_loaded" });
          if (upload.status === "failed")
            void trackOnboarding({ step: "clickhouse", event: "upload_failed" });
        }
        seen.current.set(upload.id, upload.status);
      }
      setList(next);
      setLoadError(null);
    } catch (error) {
      setLoadError(errorMessage(error, "Could not read uploads."));
    }
  }, []);

  useEffect(() => {
    // Deferred a tick, so the first read never sets state inside the effect itself.
    const timer = window.setTimeout(() => void refresh(), 0);
    return () => window.clearTimeout(timer);
  }, [refresh]);

  const transfersActive = transfers.some(
    (transfer) => transfer.phase !== "done" && transfer.phase !== "failed",
  );
  const polling = Boolean(list && shouldPoll(list.uploads));
  useEffect(() => {
    if (!polling && !transfersActive) return;
    const timer = window.setInterval(() => void refresh(), POLL_MS);
    return () => window.clearInterval(timer);
  }, [polling, transfersActive, refresh]);

  /**
   * Returns why the request failed, or null once every file is on its way.
   * `choices[i]` says where file `i` loads; a new table by default.
   */
  async function upload(
    files: readonly File[],
    choices: readonly (UploadChoice | undefined)[] = [],
  ): Promise<string | null> {
    if (!files.length) return null;
    const batch = Date.now().toString(36);
    const keyed = files.map((file, index) => ({ file, key: `${batch}-${index}` }));
    dispatch({
      type: "start",
      files: keyed.map(({ file, key }) => ({ key, name: file.name, size: file.size })),
    });
    let created: { id: string; post: PresignedPost }[];
    try {
      const request = {
        files: files.map((file, index) => {
          const choice = choices[index];
          return {
            name: file.name,
            size: file.size,
            ...(choice && choice.mode !== "new"
              ? { mode: choice.mode, target: choice.target }
              : {}),
          };
        }),
      };
      created = (
        await requestJson<{ uploads: typeof created }>("/api/uploads", withJson("POST", request))
      ).uploads;
    } catch (error) {
      const message = errorMessage(error, "Could not start the upload.");
      for (const { key } of keyed) dispatch({ type: "failed", key, error: message });
      return message;
    }
    void trackOnboarding({ step: "clickhouse", event: "upload_started" });
    await Promise.all(
      keyed.map(async ({ file, key }, index) => {
        const target = created[index];
        if (!target) {
          dispatch({ type: "failed", key, error: "Could not start this file." });
          return;
        }
        dispatch({ type: "uploading", key, uploadId: target.id });
        try {
          await sendToBucket(target.post, file, (sent) =>
            dispatch({ type: "progress", key, sent }),
          );
          dispatch({ type: "finishing", key });
          await requestJson(
            `/api/uploads/${target.id}/complete`,
            { method: "POST" },
            { fallback: "Could not finish the upload." },
          );
          seen.current.set(target.id, "queued");
          dispatch({ type: "done", key });
        } catch (error) {
          dispatch({ type: "failed", key, error: errorMessage(error, "The upload failed.") });
        }
      }),
    );
    await refresh();
    return null;
  }

  /** Runs one change and reads the list again. Returns why it failed, or null. */
  async function change(request: () => Promise<unknown>, onDone: () => void) {
    try {
      await request();
    } catch (error) {
      return errorMessage(error);
    }
    onDone();
    await refresh();
    return null;
  }

  const retryAsText = (id: string) =>
    change(
      () =>
        requestJson(
          `/api/uploads/${id}/retry`,
          { method: "POST" },
          { fallback: "Could not load the file as text." },
        ),
      () => {
        seen.current.set(id, "queued");
        void trackOnboarding({ step: "clickhouse", event: "upload_retried_as_text" });
      },
    );

  const remove = (id: string) =>
    change(
      () =>
        requestJson(
          `/api/uploads/${id}`,
          { method: "DELETE" },
          { fallback: "Could not delete the file." },
        ),
      () => void trackOnboarding({ step: "clickhouse", event: "upload_deleted" }),
    );

  return {
    list,
    loadError,
    transfers,
    dismissTransfer: (key: string) => dispatch({ type: "dismiss", key }),
    refresh,
    upload,
    retryAsText,
    remove,
  };
}

export type UploadsController = ReturnType<typeof useUploads>;
