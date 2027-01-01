"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { FormStatus } from "@/components/ui/form-status";
import { Input } from "@/components/ui/input";
import { useAsyncAction } from "@/lib/client/use-async-action";

/** One setting in whole seconds, saved on its own. Blank means the default. */
export function SecondsSettingForm({
  id,
  label,
  info,
  invalidHint,
  savedToast,
  defaultSeconds,
  min,
  max,
  seconds,
  canManage = true,
  save,
}: {
  id: string;
  label: string;
  /** What it does, behind an info icon beside the label. */
  info: string;
  /** Shown while the value is out of range. */
  invalidHint: string;
  /** A few words for the toast: "Query time saved". */
  savedToast: string;
  /** What blank means, shown as the placeholder. */
  defaultSeconds: number;
  min: number;
  max: number;
  /** The saved setting, or null for the default. */
  seconds: number | null;
  canManage?: boolean;
  save: (seconds: number | null) => Promise<unknown>;
}) {
  const [saved, setSaved] = useState(seconds);
  const [text, setText] = useState(seconds === null ? "" : String(seconds));
  const saving = useAsyncAction({ fallback: "Could not save. Try again." });
  const next = text.trim() === "" ? null : Number(text);
  const invalid = next !== null && (!Number.isInteger(next) || next < min || next > max);
  const unchanged = next === saved;

  function submit() {
    if (invalid || unchanged) return;
    void saving.run(async () => {
      await save(next);
      setSaved(next);
      toast.success(savedToast);
    });
  }

  return (
    <form
      className="max-w-md space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <Field id={id} label={label} info={info} hint={invalid ? invalidHint : null}>
        <Input
          id={id}
          inputMode="numeric"
          placeholder={String(defaultSeconds)}
          value={text}
          disabled={!canManage || saving.running}
          aria-invalid={invalid || undefined}
          onChange={(event) => {
            setText(event.target.value);
            saving.reset();
          }}
        />
      </Field>
      {canManage ? (
        <div className="flex items-center gap-3">
          <Button
            type="submit"
            size="sm"
            disabled={invalid || unchanged}
            loading={saving.running}
            loadingText="Saving…"
          >
            Save
          </Button>
          <FormStatus error={saving.error} />
        </div>
      ) : (
        <p className="text-base text-text-dim">
          Ask an organisation owner or admin to change this.
        </p>
      )}
    </form>
  );
}
