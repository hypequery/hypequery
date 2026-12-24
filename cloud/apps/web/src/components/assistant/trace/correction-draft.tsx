"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { RiCheckboxCircleLine as Saved } from "@remixicon/react";
import { Button } from "@/components/ui/button";
import type { WorkspaceDraftOption } from "@/components/app/workspace-selection";
import { draftReviewHref } from "@/components/app/workspace-selection";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { modelPageSearch, type ModelPage } from "@/components/datasets/model-navigation";
import { fixDiff, type Fix } from "@/lib/chat-record/fix";
import { draftFetch, errorOf } from "@/lib/semantic-draft/client/fetch";
import { useTraceDraft } from "./trace-draft-context";

/**
 * Where a correction goes: one of the member's drafts, or a new one
 * they name. The last draft used is offered first, so corrections collect in
 * one draft instead of one each; a new draft has no default name.
 */

/** The Select value for "New draft…". */
export const NEW_DRAFT = "new";
const REMEMBERED = "hypequery:correction-draft";

export type DraftChoice = {
  readonly drafts: readonly WorkspaceDraftOption[] | null;
  readonly choice: string;
  readonly setChoice: (choice: string) => void;
  readonly name: string;
  readonly setName: (name: string) => void;
};

/** The member's the app's drafts, with the last one a correction went to chosen. */
export function useDraftChoice(): DraftChoice {
  // Beside a draft, its corrections go to that draft.
  const inDraft = useTraceDraft()?.draftId ?? null;
  const [drafts, setDrafts] = useState<WorkspaceDraftOption[] | null>(null);
  const [choice, setChoice] = useState("");
  const [name, setName] = useState("");
  useEffect(() => {
    let live = true;
    fetch("/api/drafts", { cache: "no-store" })
      .then((response) => (response.ok ? response.json() : { drafts: [] }))
      .then((body: { drafts?: WorkspaceDraftOption[] }) => {
        if (!live) return;
        const chat = (body.drafts ?? [])
          .filter((draft) => draft.source === "chat")
          .sort((a, b) => Date.parse(b.updatedAt ?? "") - Date.parse(a.updatedAt ?? "") || 0);
        const remembered = inDraft ?? readRemembered();
        setDrafts(chat);
        setChoice((chat.find((draft) => draft.id === remembered) ?? chat[0])?.id ?? NEW_DRAFT);
      })
      .catch(() => {
        if (!live) return;
        setDrafts([]);
        setChoice(NEW_DRAFT);
      });
    return () => {
      live = false;
    };
  }, [inDraft]);
  return { drafts, choice, setChoice, name, setName };
}

function readRemembered() {
  try {
    return window.localStorage.getItem(REMEMBERED);
  } catch {
    return null;
  }
}

function remember(draftId: string) {
  try {
    window.localStorage.setItem(REMEMBERED, draftId);
  } catch {
    /* The choice is offered again next time without it. */
  }
}

/** "Save to" and, for a new draft, its name. */
export function DraftPicker({ id, state }: { id: string; state: DraftChoice }) {
  const { drafts, choice, setChoice, name, setName } = state;
  const inDraft = useTraceDraft();
  const current = inDraft ? drafts?.find((draft) => draft.id === inDraft.draftId) : undefined;
  // Beside a draft there is nothing to choose: it goes into this one.
  if (current)
    return (
      <p data-slot="draft-fixed" className="text-base text-muted-foreground">
        Saving to this draft: <b className="font-medium text-foreground">{current.name}</b>
      </p>
    );
  return (
    <>
      <Field id={`${id}-draft`} label="Save to">
        <Select value={choice} onValueChange={setChoice} disabled={drafts === null}>
          <SelectTrigger id={`${id}-draft`} className="h-9">
            <SelectValue placeholder="Loading drafts…" />
          </SelectTrigger>
          <SelectContent>
            {(drafts ?? []).map((draft) => (
              <SelectItem key={draft.id} value={draft.id}>
                {draft.name}
              </SelectItem>
            ))}
            {drafts?.length ? <SelectSeparator /> : null}
            <SelectItem value={NEW_DRAFT}>New draft…</SelectItem>
          </SelectContent>
        </Select>
      </Field>
      {choice === NEW_DRAFT ? (
        <Field id={`${id}-draft-name`} label="New draft name">
          <Input
            id={`${id}-draft-name`}
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="e.g. plan-synonyms"
            maxLength={64}
            required
          />
        </Field>
      ) : null}
    </>
  );
}

/** The chosen draft, creating the new one first; a string says what's missing or wrong. */
export async function resolveDraft(
  state: DraftChoice,
): Promise<{ draftId: string; draftName: string } | string> {
  if (state.choice !== NEW_DRAFT) {
    const draft = state.drafts?.find((each) => each.id === state.choice);
    if (!draft) return "Choose a draft.";
    remember(draft.id);
    return { draftId: draft.id, draftName: draft.name };
  }
  const name = state.name.trim();
  if (!name) return "Name the new draft.";
  const response = await fetch("/api/drafts", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name }),
  });
  const body = (await response.json().catch(() => ({}))) as {
    draft?: { id: string; name: string };
    error?: string;
  };
  if (!response.ok || !body.draft) return body.error ?? "Could not create the draft.";
  remember(body.draft.id);
  window.dispatchEvent(new Event("hypequery:drafts-refresh"));
  return { draftId: body.draft.id, draftName: body.draft.name };
}

/** Where a saved fix lives in the draft, to see or edit it there. */
export function draftHrefFor(draftId: string, fix: Fix, kind?: string): string {
  const page: ModelPage | null =
    fix.target === "glossary"
      ? { view: "documents", doc: "glossary" }
      : fix.target === "convention"
        ? { view: "documents", doc: "business" }
        : fix.target === "field-metadata"
          ? {
              view: "dataset",
              dataset: fix.dataset,
              tab: kind === "measure" ? "measures" : "dimensions",
            }
          : null;
  if (!page) return `/chat?draft=${encodeURIComponent(draftId)}`;
  return `/datasets?${modelPageSearch(new URLSearchParams({ draft: draftId }), page)}`;
}

export { draftReviewHref };

/** Takes a saved fix back out of its draft, while nothing has changed there since. */
export async function undoFix(input: {
  answerId: string;
  draftId: string;
  revision: number;
}): Promise<string | null> {
  const response = await draftFetch(null, "/api/assistant/fixes/undo", {
    method: "POST",
    json: input,
  });
  if (response.ok) {
    window.dispatchEvent(new Event("hypequery:drafts-refresh"));
    return null;
  }
  return errorOf(response, "Couldn't undo it.");
}

/** "Saved to draft …" with Open draft and, while it still applies, Undo. */
export function toastSaved(input: {
  draftName: string;
  fix: Fix;
  open: () => void;
  undo?: () => Promise<void>;
}) {
  const change = fixDiff(input.fix).lines[0]?.replace(/^\+ /, "");
  // Our own layout: Sonner's inline action and cancel squeezed beside the title and ran off
  // the edge.
  toast.custom((id) => (
    <div
      role="status"
      data-slot="saved-toast"
      className="flex w-[356px] max-w-[calc(100vw-2rem)] flex-col gap-2 rounded-lg border border-border bg-card p-3 text-base"
    >
      <div className="flex items-start gap-2">
        <Saved aria-hidden className="mt-0.5 size-4 shrink-0 text-success" />
        <div className="min-w-0">
          <p className="font-medium text-foreground">Saved to draft {input.draftName}</p>
          {change ? (
            <p className="break-words font-mono text-sm text-muted-foreground">{change}</p>
          ) : null}
        </div>
      </div>
      <div className="flex items-center justify-end gap-1">
        {input.undo ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 px-2.5 text-muted-foreground"
            onClick={() => {
              toast.dismiss(id);
              void input.undo!();
            }}
          >
            Undo
          </Button>
        ) : null}
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-7 px-2.5"
          onClick={() => {
            toast.dismiss(id);
            input.open();
          }}
        >
          Open draft
        </Button>
      </div>
    </div>
  ));
}
