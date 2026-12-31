"use client";

import { Button } from "@/components/ui/button";
import { FormStatus } from "@/components/ui/form-status";
import { InlineNotice } from "@/components/ui/page-section";
import {
  RETENTION_KEYS,
  RETENTION_PERIODS,
  retentionDays,
  type RetentionSettings,
} from "@/lib/retention/periods";
import { RETENTION_LABELS } from "@/lib/retention/text";
import { plural } from "@/lib/text/format";
import { useRetentionSave } from "./use-retention-save";

/**
 * The periods an organisation set while its plan included them, for when it
 * no longer does: they still apply, and each can go back to its default.
 */
export function SavedRetention({ settings: initial }: { settings: RetentionSettings }) {
  const { settings, save, saving, saved, error, dialog } = useRetentionSave(initial);
  return (
    <div className="max-w-2xl space-y-4">
      <InlineNotice>
        This organisation&apos;s plan no longer includes custom data retention. The periods below
        still apply, and nothing is deleted early. You can return one to its default.
      </InlineNotice>
      <ul className="divide-y divide-border text-base">
        {RETENTION_KEYS.map((key) => (
          <li key={key} className="flex items-center justify-between gap-6 py-3">
            <div className="min-w-0">
              <p className="font-medium text-foreground">{RETENTION_LABELS[key].name}</p>
              <p className="text-muted-foreground">
                Kept for {plural(retentionDays(settings, key), "day")}
              </p>
            </div>
            {settings[key] === null ? null : (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="shrink-0"
                disabled={saving}
                aria-label={`Return ${RETENTION_LABELS[key].name.toLowerCase()} to ${RETENTION_PERIODS[key].defaultDays} days`}
                onClick={() => save({ [key]: null })}
              >
                Return to {RETENTION_PERIODS[key].defaultDays} days
              </Button>
            )}
          </li>
        ))}
      </ul>
      <FormStatus error={error} success={saved ? "Saved." : null} />
      {dialog}
    </div>
  );
}
