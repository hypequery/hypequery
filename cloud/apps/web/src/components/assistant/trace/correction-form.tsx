"use client";

import { useId, useState } from "react";
import { toast } from "sonner";
import type { ReadingPart } from "@hypequery/embed/internal/ui";
import { SHARED_WITH_TEAM } from "@/components/assistant/inbox/shared-notice";
import { Button } from "@/components/ui/button";
import { ErrorNotice } from "@/components/ui/error-notice";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useAsyncAction } from "@/lib/client/use-async-action";
import { DraftPicker, useDraftChoice } from "./correction-draft";
import {
  causeOf,
  fieldsFor,
  fixFrom,
  FORM_TITLES,
  initialValues,
  quoted,
  type CorrectionKind,
  type CorrectionValues,
} from "./correction-options";
import { sendCorrection } from "./fix-requests";
import { useSaveFix, type StagedCorrection } from "./use-save-fix";

/**
 * The form for one correction, inside the step it corrects. Editors save it
 * into a draft they pick or name, reviewed and published like any model change;
 * a new measure is queued for that draft's assistant. Everyone else sends it to
 * the team. `onStaged` hears of a draft change so the panel can show where it went.
 */
export function CorrectionForm({
  answerId,
  part,
  kind,
  dataset,
  editor,
  onStaged,
  onUndone,
  onCancel,
}: {
  answerId: string;
  part: ReadingPart;
  kind: CorrectionKind;
  dataset: string;
  editor: boolean;
  onStaged: (staged: StagedCorrection) => void;
  /** Undo from the toast took it back out of the draft. */
  onUndone: () => void;
  onCancel: () => void;
}) {
  const id = useId();
  const draft = useDraftChoice();
  const saveFix = useSaveFix({ answerId, partId: part.id, partKind: part.kind, onUndone });
  const { run, running, error } = useAsyncAction({ fallback: "That didn't work." });
  const [values, setValues] = useState(() => initialValues(part));
  const set = (change: Partial<CorrectionValues>) =>
    setValues((current) => ({ ...current, ...change }));
  const fields = fieldsFor(part);

  const submit = async () => {
    const fix = fixFrom(kind, values, part, dataset);
    if (!editor) {
      await sendCorrection({
        answerId,
        partId: part.id,
        note: `${FORM_TITLES[kind]} for ${quoted(part)}`,
        fix,
      });
      toast.success("Sent to your team", { description: "With this explanation attached." });
      onCancel();
      return;
    }
    const staged = await saveFix({ draft, fix, cause: causeOf(kind, part) });
    if (staged) onStaged(staged);
    else onCancel();
  };

  const submitLabel = !editor
    ? "Send to your team"
    : kind === "measure"
      ? "Queue in draft"
      : "Save";

  return (
    <form
      data-slot="correction-form"
      aria-label={FORM_TITLES[kind]}
      className="flex flex-col gap-3 rounded-md border border-border bg-bg-alt p-3"
      onSubmit={(event) => {
        event.preventDefault();
        void run(submit);
      }}
    >
      <p className="text-sm font-medium">{FORM_TITLES[kind]}</p>
      {kind === "glossary" ? (
        <>
          <Field id={`${id}-term`} label="Term">
            <Input
              id={`${id}-term`}
              value={values.term}
              onChange={(event) => set({ term: event.target.value })}
            />
          </Field>
          <Field id={`${id}-meaning`} label="What it means">
            <Textarea
              id={`${id}-meaning`}
              rows={2}
              placeholder="Paid orders, after refunds"
              value={values.meaning}
              onChange={(event) => set({ meaning: event.target.value })}
            />
          </Field>
        </>
      ) : null}
      {(kind === "glossary" || kind === "synonym") && fields.length ? (
        <Field id={`${id}-field`} label={kind === "glossary" ? "The field it means" : "Field"}>
          <Select value={values.field} onValueChange={(field) => set({ field })}>
            <SelectTrigger id={`${id}-field`} className="h-9">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {fields.map((candidate) => (
                <SelectItem key={candidate} value={candidate}>
                  {candidate}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      ) : null}
      {kind === "synonym" ? (
        <Field id={`${id}-synonym`} label="Synonym">
          <Input
            id={`${id}-synonym`}
            value={values.synonym}
            onChange={(event) => set({ synonym: event.target.value })}
          />
        </Field>
      ) : null}
      {kind === "convention" ? (
        <Field
          id={`${id}-text`}
          label="The default"
          hint={`Instead of ${part.label}. Saved as a convention every answer follows once the draft is published.`}
        >
          <Textarea
            id={`${id}-text`}
            rows={2}
            placeholder="Without a period, use the last 12 months"
            value={values.text}
            onChange={(event) => set({ text: event.target.value })}
          />
        </Field>
      ) : null}
      {kind === "measure" ? (
        <>
          <Field id={`${id}-name`} label="Name">
            <Input
              id={`${id}-name`}
              value={values.name}
              onChange={(event) => set({ name: event.target.value })}
            />
          </Field>
          <Field
            id={`${id}-text`}
            label="How it's calculated"
            hint="The draft's assistant writes it into the dataset from this; you review it before it's published."
          >
            <Textarea
              id={`${id}-text`}
              rows={3}
              placeholder="Sum of order totals minus refunds, for paid orders only"
              value={values.text}
              onChange={(event) => set({ text: event.target.value })}
            />
          </Field>
        </>
      ) : null}
      {editor ? <DraftPicker id={id} state={draft} /> : null}
      {error ? <ErrorNotice message={error} /> : null}
      {/* Sending it shares this one question and answer with the team's Inbox (decision 0014). */}
      {editor ? null : <p className="text-xs text-muted-foreground">{SHARED_WITH_TEAM}</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
          Cancel
        </Button>
        <Button
          type="submit"
          size="sm"
          loading={running}
          disabled={running || (editor && draft.drafts === null)}
        >
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}
