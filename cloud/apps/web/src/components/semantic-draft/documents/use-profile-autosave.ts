"use client";
import { useEffect, useRef, useState } from "react";
import { errorMessage } from "@/lib/client/error-message";
import { sameDraftPage, useUnsavedChangesGuard } from "../use-unsaved-changes-guard";
import type { BusinessProfile } from "@/lib/semantic-draft/draft/business-profile";

export type AutosaveStatus =
  | { readonly kind: "idle" }
  | { readonly kind: "saving" }
  | { readonly kind: "saved" }
  | { readonly kind: "error"; readonly message: string };

/**
 * Saves business-profile edits as they're made, one save at a time. Edits made
 * during a save wait and go together on top of the profile that save returned,
 * so nothing typed is lost or sent against a stale copy.
 */
export function useProfileAutosave(
  profile: BusinessProfile,
  onSave: ((profile: BusinessProfile) => Promise<string | null>) | undefined,
) {
  const [status, setStatus] = useState<AutosaveStatus>({ kind: "idle" });
  const latest = useRef(profile);
  // The newest save function: after a conflict it carries the reloaded revision.
  const save = useRef(onSave);
  useEffect(() => {
    latest.current = profile;
    save.current = onSave;
  }, [profile, onSave]);
  const pending = useRef<Partial<BusinessProfile> | null>(null);
  const running = useRef(false);
  // A save waiting or in flight: leaving now would lose it.
  useUnsavedChangesGuard(() => running.current || pending.current !== null, {
    stays: sameDraftPage,
  });

  const flush = async () => {
    if (running.current || !pending.current || !save.current) return;
    running.current = true;
    const patch = pending.current;
    pending.current = null;
    setStatus({ kind: "saving" });
    const error = await save
      .current({ ...latest.current, ...patch })
      .catch((failure: unknown) => errorMessage(failure, "Could not save. Try again."));
    running.current = false;
    if (error) {
      // Kept for the next attempt: a later edit, or the retry button.
      pending.current = { ...patch, ...(pending.current ?? {}) };
      setStatus({ kind: "error", message: error });
      return;
    }
    // The saved edit counts before the reloaded profile renders, so a queued
    // save can't send the copy from before it and undo it.
    latest.current = { ...latest.current, ...patch };
    if (pending.current) void flush();
    else setStatus({ kind: "saved" });
  };

  return {
    status,
    save: (patch: Partial<BusinessProfile>) => {
      pending.current = { ...pending.current, ...patch };
      void flush();
    },
    retry: () => void flush(),
  };
}
