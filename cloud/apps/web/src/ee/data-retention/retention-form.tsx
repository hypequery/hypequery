"use client";

import { useState } from "react";
import { useRetentionSave } from "@/components/settings/use-retention-save";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { FormStatus } from "@/components/ui/form-status";
import { Input } from "@/components/ui/input";
import {
  isRetentionDays,
  RETENTION_KEYS,
  RETENTION_PERIODS,
  type RetentionChanges,
  type RetentionKey,
  type RetentionSettings,
} from "@/lib/retention/periods";
import { RETENTION_LABELS } from "@/lib/retention/text";

const asText = (days: number | null) => (days === null ? "" : String(days));

/** What a field holds: null when it's blank (the default), NaN when it isn't a number. */
const asDays = (text: string) => (text.trim() === "" ? null : Number(text));

/** Settings › Data retention: a number of days for each kind of history. Blank is the default. */
export function RetentionForm({ settings: initial }: { settings: RetentionSettings }) {
  const { settings, save, saving, saved, error, touched, dialog } = useRetentionSave(initial);
  const [text, setText] = useState<Record<RetentionKey, string>>({
    requestLogs: asText(initial.requestLogs),
    chats: asText(initial.chats),
    auditLog: asText(initial.auditLog),
  });

  const isInvalid = (key: RetentionKey) => {
    const days = asDays(text[key]);
    return days !== null && !isRetentionDays(key, days);
  };
  const changes: RetentionChanges = Object.fromEntries(
    RETENTION_KEYS.map((key) => [key, asDays(text[key])] as const).filter(
      // The default's own number and a blank field are the same setting.
      ([key, days]) =>
        (days ?? RETENTION_PERIODS[key].defaultDays) !==
        (settings[key] ?? RETENTION_PERIODS[key].defaultDays),
    ),
  );
  const canSave = Object.keys(changes).length > 0 && !RETENTION_KEYS.some(isInvalid);

  return (
    <form
      className="max-w-md space-y-5"
      onSubmit={(event) => {
        event.preventDefault();
        if (canSave) save(changes);
      }}
    >
      {RETENTION_KEYS.map((key) => {
        const { defaultDays, minDays, maxDays } = RETENTION_PERIODS[key];
        const { name, description } = RETENTION_LABELS[key];
        return (
          <Field
            key={key}
            id={`retention-${key}`}
            label={`${name} (days)`}
            hint={
              isInvalid(key)
                ? `Enter whole days from ${minDays} to ${maxDays}, or leave it blank.`
                : `${description} From ${minDays} to ${maxDays}. Blank is the default, ${defaultDays}.`
            }
          >
            <Input
              id={`retention-${key}`}
              inputMode="numeric"
              placeholder={String(defaultDays)}
              value={text[key]}
              disabled={saving}
              aria-invalid={isInvalid(key) || undefined}
              onChange={(event) => {
                setText((current) => ({ ...current, [key]: event.target.value }));
                touched();
              }}
            />
          </Field>
        );
      })}
      <div className="flex items-center gap-3">
        <Button type="submit" size="sm" disabled={!canSave} loading={saving} loadingText="Saving…">
          Save
        </Button>
        <FormStatus error={error} success={saved ? "Saved." : null} />
      </div>
      {dialog}
    </form>
  );
}
