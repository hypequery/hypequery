"use client";
import { useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { ErrorNotice } from "@/components/ui/error-notice";
import { Input } from "@/components/ui/input";
import type { ChangeRow } from "@/lib/semantic-draft/review/change-set";
import { definitionOf, withDefinition } from "@/lib/semantic-draft/contract/measure-definition";
import { measureEditOf } from "@/lib/semantic-draft/contract/measure-input";
import { cn } from "@/lib/utils";
import { errorMessage } from "@/lib/client/error-message";
import { RequestError } from "@/lib/client/fetch";
import type { MeasurePreview } from "@/lib/semantic-draft/client/measure-editor";
import type { DraftWorkingCopy } from "../use-draft-working-copy";
import { Badge, type Contract } from "./change-set-parts";

/**
 * Edits one measure of `base` with the same validation as the Data Model
 * table. `proposal` validates against a staged proposal instead of the draft;
 * `onCommit` decides where the result goes (the draft, or the proposal).
 */
export function MeasureRowEditor({
  row,
  model,
  base,
  proposal,
  onCommit,
  onDone,
  blocked,
}: {
  row: ChangeRow;
  model: DraftWorkingCopy;
  base: Contract;
  proposal: boolean;
  onCommit: (contract: Contract) => Promise<void>;
  /** Called with the measure's name after a commit, which may be a new name. */
  onDone: (savedName?: string) => void;
  blocked: boolean;
}) {
  const state = model.state!;
  const dataset = base.datasets.find((item) => item.name === row.dataset);
  const edits = dataset?.measures.map(measureEditOf) ?? [];
  const index = edits.findIndex((edit) => edit.name === row.name);
  const original = edits[index];
  const [name, setName] = useState(row.name);
  const [definition, setDefinition] = useState(original ? definitionOf(original) : "");
  const [preview, setPreview] = useState<{ key: string; result: MeasurePreview } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const candidate = original
    ? edits.map((edit, i) => (i === index ? withDefinition(edit, name.trim(), definition) : edit))
    : [];
  const key = JSON.stringify({
    dataset: row.dataset,
    expectedRevision: state.revision,
    measures: candidate,
    ...(proposal ? { against: base } : {}),
  });
  const current = preview?.key === key ? preview.result : null;

  const hasOriginal = original !== undefined;
  useEffect(() => {
    if (!hasOriginal) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void fetch(`/api/drafts/${encodeURIComponent(state.deploymentDraftId)}/measures/validate`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: key,
        signal: controller.signal,
      })
        .then(async (response) => {
          const result = (await response.json()) as MeasurePreview;
          if (!controller.signal.aborted)
            setPreview({ key, result: { ...result, ok: response.ok && result.ok } });
        })
        .catch(() => {
          if (!controller.signal.aborted)
            setPreview({ key, result: { ok: false, error: "Could not check this measure." } });
        });
    }, 300);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
    // `key` covers the candidate; the measure object itself is rebuilt every render.
  }, [key, hasOriginal, state.deploymentDraftId]);

  if (!original)
    return <ErrorNotice message="This measure has changed since." className="px-3.5 py-2" />;

  const message = current
    ? current.ok
      ? null
      : (current.error ?? current.issues?.[0]?.message ?? "This definition is not valid.")
    : null;
  const update = async () => {
    if (!current?.ok || !current.contract) return;
    setSaving(true);
    setError(null);
    try {
      await onCommit(current.contract);
      onDone(name.trim());
    } catch (failure) {
      setError(errorMessage(failure, "Could not update the measure."));
      if (failure instanceof RequestError && failure.status === 409) void model.reload();
    } finally {
      setSaving(false);
    }
  };
  return (
    <form
      className="flex flex-col gap-2 bg-accent-soft px-3.5 pb-3 pt-2.5"
      onSubmit={(event) => {
        event.preventDefault();
        void update();
      }}
    >
      <div className="flex items-center gap-2 text-base text-muted-foreground">
        <Badge change={row.change} />
        {row.kind}
      </div>
      <div className="grid gap-2 sm:grid-cols-[1fr_2fr]">
        <label
          className="flex flex-col gap-1 text-base text-muted-foreground"
          htmlFor={`${id}-name`}
        >
          Name
          <Input
            id={`${id}-name`}
            value={name}
            onChange={(event) => setName(event.target.value)}
            className="h-8 font-mono text-base"
            autoComplete="off"
          />
        </label>
        <label
          className="flex flex-col gap-1 text-base text-muted-foreground"
          htmlFor={`${id}-definition`}
        >
          Definition
          <Input
            id={`${id}-definition`}
            value={definition}
            onChange={(event) => setDefinition(event.target.value)}
            className="h-8 font-mono text-base"
            autoComplete="off"
            aria-invalid={message ? true : undefined}
            aria-describedby={`${id}-status`}
            autoFocus
          />
        </label>
      </div>
      <div className="flex items-center gap-2">
        <span
          id={`${id}-status`}
          role="status"
          className={cn(
            "min-w-0 flex-1 text-base",
            message || error ? "text-destructive" : "text-success",
          )}
        >
          {error ?? message ?? (current ? "Valid" : "Checking…")}
        </span>
        <Button type="button" variant="outline" size="sm" onClick={() => onDone()}>
          Cancel
        </Button>
        <Button type="submit" size="sm" loading={saving} disabled={!current?.ok || blocked}>
          Update
        </Button>
      </div>
    </form>
  );
}
