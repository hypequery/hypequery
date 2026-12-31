"use client";

import { useState } from "react";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { requestJson, RequestError, withJson } from "@/lib/client/fetch";
import { useAsyncAction } from "@/lib/client/use-async-action";
import {
  RETENTION_KEYS,
  retentionDays,
  shortenedPeriods,
  type RetentionChanges,
  type RetentionKey,
  type RetentionSettings,
} from "@/lib/retention/periods";
import { retentionDeletes } from "@/lib/retention/text";

type Pending = { readonly changes: RetentionChanges; readonly shortened: readonly RetentionKey[] };

/** The periods the server found shorter than the ones this page was showing, from its 409. */
function shortenedIn(failure: unknown): readonly RetentionKey[] {
  if (!(failure instanceof RequestError) || failure.status !== 409) return [];
  const { shortened } = (failure.body ?? {}) as { shortened?: unknown };
  return Array.isArray(shortened) ? RETENTION_KEYS.filter((key) => shortened.includes(key)) : [];
}

/**
 * Saves retention periods, asking first when one gets shorter: the next
 * clean-up then deletes data for good. Render `dialog` beside the controls.
 */
export function useRetentionSave(initial: RetentionSettings) {
  const [settings, setSettings] = useState(initial);
  const [pending, setPending] = useState<Pending | null>(null);
  const [saved, setSaved] = useState(false);
  const saving = useAsyncAction({ fallback: "Could not save. Try again." });

  const send = (changes: RetentionChanges, confirmDeletion: boolean) =>
    saving.run(async () => {
      try {
        const result = await requestJson<{ settings: RetentionSettings }>(
          "/api/settings/data-retention",
          withJson("PUT", { ...changes, confirmDeletion }),
        );
        setSettings(result.settings);
        setPending(null);
        setSaved(true);
      } catch (failure) {
        // Someone else changed a period since this page loaded, so this is a shorter one after all.
        const shortened = shortenedIn(failure);
        if (!shortened.length) throw failure;
        setPending({ changes, shortened });
      }
    });

  function save(changes: RetentionChanges) {
    setSaved(false);
    const shortened = shortenedPeriods(settings, changes);
    if (shortened.length > 0) {
      saving.reset();
      setPending({ changes, shortened });
    } else void send(changes, false);
  }

  const next = { ...settings, ...pending?.changes };
  const dialog = (
    <ConfirmDialog
      open={pending !== null}
      title="Permanently delete older data?"
      description="A shorter period deletes data that is already stored, the next time the clean-up runs. It can't be undone."
      error={saving.error}
      confirmLabel="Save and delete"
      pendingLabel="Saving…"
      destructive
      pending={saving.running}
      onConfirm={() => {
        if (pending) void send(pending.changes, true);
      }}
      onCancel={() => {
        saving.reset();
        setPending(null);
      }}
    >
      <ul className="list-disc space-y-1 pl-5 text-base">
        {pending?.shortened.map((key) => (
          <li key={key}>{retentionDeletes(key, retentionDays(next, key))}</li>
        ))}
      </ul>
    </ConfirmDialog>
  );

  return {
    settings,
    save,
    saving: saving.running,
    /** Shown beside the controls; the dialog shows its own while it's open. */
    error: pending ? null : saving.error,
    saved,
    /** An edit since: the last save's outcome no longer describes the page. */
    touched: () => {
      setSaved(false);
      saving.reset();
    },
    dialog,
  };
}
