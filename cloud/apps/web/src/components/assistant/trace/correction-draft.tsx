"use client";

import { useState } from "react";
import type { WorkspaceDraftOption } from "@/components/app/workspace-selection";
import { modelPageSearch, type ModelPage } from "@/components/datasets/model-navigation";
import { ErrorNotice } from "@/components/ui/error-notice";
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
import type { Fix } from "@/lib/chat-record/fix";
import { announceDraftsChanged } from "@/lib/client/drafts-refresh";
import { requestJson, withJson } from "@/lib/client/fetch";
import { useLoaded } from "@/lib/client/use-loaded";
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
  /** Null until they load, or while `error` says they couldn't be. */
  readonly drafts: readonly WorkspaceDraftOption[] | null;
  readonly error: string | null;
  readonly reload: () => void;
  readonly choice: string;
  readonly setChoice: (choice: string) => void;
  readonly name: string;
  readonly setName: (name: string) => void;
  /** The new draft exists now: later saves go to it instead of creating it again. */
  readonly onCreated: (draft: { id: string; name: string }) => void;
};

/** The member's chat drafts, newest first, and the one a correction last went to. */
async function readDrafts() {
  const { drafts } = await requestJson<{ drafts?: WorkspaceDraftOption[] }>(
    "/api/drafts",
    undefined,
    { fallback: "Could not load your drafts." },
  );
  const updated = (draft: WorkspaceDraftOption) => Date.parse(draft.updatedAt ?? "") || 0;
  return {
    drafts: (drafts ?? [])
      .filter((draft) => draft.source === "chat")
      .sort((a, b) => updated(b) - updated(a)),
    remembered: readRemembered(),
  };
}

/** The member's drafts, with the last one a correction went to chosen. */
export function useDraftChoice(): DraftChoice {
  // Beside a draft, its corrections go to that draft.
  const inDraft = useTraceDraft()?.draftId;
  const { data, setData, error, reload } = useLoaded(readDrafts);
  const [picked, setChoice] = useState<string | null>(null);
  const [name, setName] = useState("");
  const drafts = data?.drafts ?? null;
  const preferred = inDraft ?? data?.remembered;
  const suggested = drafts?.find((draft) => draft.id === preferred) ?? drafts?.[0];
  return {
    drafts,
    error,
    reload,
    choice: drafts ? (picked ?? suggested?.id ?? NEW_DRAFT) : "",
    setChoice,
    name,
    setName,
    onCreated: (draft) => {
      setData((current) => ({
        remembered: draft.id,
        drafts: [{ ...draft, source: "chat" as const }, ...(current?.drafts ?? [])],
      }));
      setChoice(draft.id);
    },
  };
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
  if (state.error && !drafts)
    return <ErrorNotice message={state.error} onRetry={() => void state.reload()} />;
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

/** The chosen draft, creating the new one first. Throws with what's missing or wrong. */
export async function resolveDraft(
  state: DraftChoice,
): Promise<{ draftId: string; draftName: string }> {
  if (state.choice !== NEW_DRAFT) {
    const draft = state.drafts?.find((each) => each.id === state.choice);
    if (!draft) throw new Error("Choose a draft.");
    remember(draft.id);
    return { draftId: draft.id, draftName: draft.name };
  }
  const name = state.name.trim();
  if (!name) throw new Error("Name the new draft.");
  const { draft } = await requestJson<{ draft: { id: string; name: string } }>(
    "/api/drafts",
    withJson("POST", { name }),
    { fallback: "Could not create the draft." },
  );
  remember(draft.id);
  announceDraftsChanged();
  state.onCreated(draft);
  return { draftId: draft.id, draftName: draft.name };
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
