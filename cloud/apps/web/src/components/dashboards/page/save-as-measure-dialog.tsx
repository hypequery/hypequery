"use client";

import { useId, useState } from "react";
import { toast } from "sonner";
import type { SaveAsMeasureRequest } from "@hypequery/embed/internal/dashboard";
import {
  DraftPicker,
  resolveDraft,
  useDraftChoice,
} from "@/components/assistant/trace/correction-draft";
import { announceDraftsChanged } from "@/lib/client/drafts-refresh";
import { useAsyncAction } from "@/lib/client/use-async-action";
import { draftJson } from "@/lib/semantic-draft/client/fetch";
import { modelPageSearch } from "@/components/datasets/model-navigation";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ErrorNotice } from "@/components/ui/error-notice";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

/**
 * "Save as a measure" (decision 0032 §5): a tile's filtered measure or
 * ratio, named and written into one of the member's drafts, as Correct saves a
 * fix. The tile keeps its own until the measure is published.
 */
export function SaveAsMeasureDialog({
  request,
  onClose,
}: {
  readonly request: SaveAsMeasureRequest | null;
  readonly onClose: () => void;
}) {
  return (
    <Dialog open={request !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Save as a measure</DialogTitle>
          <DialogDescription className="sr-only">
            Name the measure and choose the draft it goes into.
          </DialogDescription>
        </DialogHeader>
        {/* Mounted per request, so each opens with that number's own name. */}
        {request ? <SaveAsMeasureForm request={request} onClose={onClose} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function SaveAsMeasureForm({
  request,
  onClose,
}: {
  readonly request: SaveAsMeasureRequest;
  readonly onClose: () => void;
}) {
  const id = useId();
  const draft = useDraftChoice();
  const [name, setName] = useState(request.name);
  const [label, setLabel] = useState(request.label);
  const saving = useAsyncAction({ fallback: "Could not save the measure." });
  const nameError =
    name && !IDENTIFIER.test(name)
      ? "A name is letters, digits and underscores, starting with a letter."
      : null;

  const save = () =>
    saving.run(async () => {
      const { draftId, draftName } = await resolveDraft(draft);
      await draftJson("/api/semantic-draft/measures", {
        draftId,
        json: { ...request, name: name.trim(), label: label.trim() },
        fallback: "Could not save the measure.",
      });
      announceDraftsChanged();
      const href = `/datasets?${modelPageSearch(new URLSearchParams({ draft: draftId }), {
        view: "dataset",
        dataset: request.dataset,
        tab: "measures",
      })}`;
      toast.success(`Saved to ${draftName}`, {
        action: { label: "Open draft", onClick: () => window.open(href, "_blank", "noopener") },
      });
      onClose();
    });

  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        // The tile editor is a form too: this one's submit stays here.
        event.preventDefault();
        event.stopPropagation();
        void save();
      }}
    >
      <Field id={`${id}-label`} label="Label">
        <Input
          id={`${id}-label`}
          value={label}
          onChange={(event) => setLabel(event.target.value)}
          maxLength={200}
          required
        />
      </Field>
      <Field id={`${id}-name`} label="Name">
        <Input
          id={`${id}-name`}
          value={name}
          onChange={(event) => setName(event.target.value)}
          maxLength={128}
          className="font-mono"
          aria-invalid={nameError ? true : undefined}
          required
        />
      </Field>
      <DraftPicker id={id} state={draft} />
      {saving.error ? <ErrorNotice message={saving.error} /> : null}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>
          Cancel
        </Button>
        <Button
          type="submit"
          size="sm"
          loading={saving.running}
          disabled={saving.running || Boolean(nameError) || !name.trim() || !label.trim()}
          {...(nameError ? { title: nameError } : {})}
        >
          Save to draft
        </Button>
      </div>
    </form>
  );
}
