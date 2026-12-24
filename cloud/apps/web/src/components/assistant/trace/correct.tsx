"use client";

import { SHARED_WITH_TEAM } from "@/components/assistant/inbox/shared-notice";
import { useEffect, useId, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  RiArrowDownSLine as Open,
  RiBookOpenLine as Glossary,
  RiAddLine as Measure,
  RiEqualizerLine as Convention,
  RiPencilLine as Pencil,
  RiPriceTag3Line as Synonym,
  RiFileEditLine as OpenDraft,
  RiUploadCloud2Line as Publish,
  RiArrowGoBackLine as UndoIcon,
} from "@remixicon/react";
import type { ReadingPart } from "@hypequery/embed/internal/ui";
import { ActionMenu, ActionMenuItem, MoreActionsMenu } from "@/components/ui/action-menu";
import { Button } from "@/components/ui/button";
import { ErrorNotice } from "@/components/ui/error-notice";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { storeChatHandoff } from "@/components/semantic-draft/chat/chat-handoff";
import { toast } from "sonner";
import {
  DraftPicker,
  draftHrefFor,
  draftReviewHref,
  resolveDraft,
  toastSaved,
  undoFix,
  useDraftChoice,
} from "./correction-draft";
import { fixDiff, type Cause, type Fix } from "@/lib/chat-record/fix";
import { sendToChat } from "@/lib/semantic-draft/client/chat-events";
import { useTraceDraft } from "./trace-draft-context";
import { draftFetch, errorOf } from "@/lib/semantic-draft/client/fetch";
import { cn } from "@/lib/utils";

/**
 * Correcting a step of an answer (the Explain panel): a menu of what can be
 * changed for that step, a short form for each, and where the change went.
 * Editors save glossary and field changes straight into a draft they pick or
 * name (reviewed and published like any model change), and queue a new
 * measure for a draft's assistant; a toast says where it went, with Open
 * draft and Undo. Everyone else sends the same correction to their team. A default the
 * question didn't ask for (a time range, a sort) is corrected with a
 * convention in the business context.
 */

export type CorrectionKind = "glossary" | "synonym" | "measure" | "convention";

export type Correcting = { readonly partId: string; readonly kind: CorrectionKind };

/** A correction saved into a draft, shown under the steps until it is published. */
export type StagedCorrection = {
  readonly draftId: string;
  readonly draftName?: string;
  readonly fix: Fix;
  /** The draft's revision right after it was saved, while Undo can still take it back. */
  readonly revision?: number;
};

const number = new Intl.NumberFormat("en", { maximumFractionDigits: 2, notation: "compact" });

async function post<T>(path: string, body: unknown): Promise<T> {
  const response = await draftFetch(null, path, { method: "POST", json: body });
  if (!response.ok) throw new Error(await errorOf(response, "That didn't work. Try again."));
  return (await response.json()) as T;
}

const quoted = (part: ReadingPart) => (part.phrase ? `“${part.phrase}”` : part.label);

/** What a part can be corrected with; a part carried from an earlier question has nothing. */
export function correctionsFor(part: ReadingPart): { kind: CorrectionKind; label: string }[] {
  const glossary = part.checks?.find((check) => check.source === "glossary" && check.found);
  const fieldPart = part.kind === "measure" || part.kind === "dimension";
  const origin = part.origin ?? (part.state === "assumed" ? "default" : "inferred");
  if (origin === "earlier") return [];
  if (origin === "default")
    return fieldPart
      ? [
          { kind: "glossary", label: `Add a word for ${part.label} to the glossary` },
          { kind: "synonym", label: `Add a synonym on ${part.label}` },
        ]
      : [{ kind: "convention", label: "Set a default in your business context" }];
  return [
    {
      kind: "glossary",
      label: glossary ? "Change the glossary meaning" : `Add ${quoted(part)} to the glossary`,
    },
    ...(fieldPart && part.phrase
      ? [{ kind: "synonym" as const, label: `Add ${quoted(part)} as a synonym on a field` }]
      : []),
    ...(fieldPart
      ? [
          {
            kind: "measure" as const,
            label: part.kind === "measure" ? "Create a new measure" : "Create a new dimension",
          },
        ]
      : []),
  ];
}

const ICONS: Record<CorrectionKind, typeof Glossary> = {
  glossary: Glossary,
  synonym: Synonym,
  measure: Measure,
  convention: Convention,
};

/** "Correct ▾" on a step: what can be changed in your definitions or the dataset. */
export function CorrectMenu({
  part,
  onPick,
}: {
  part: ReadingPart;
  onPick: (kind: CorrectionKind) => void;
}) {
  const [open, setOpen] = useState(false);
  const items = correctionsFor(part);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-slot="correct-menu"
          className="h-7 gap-1 px-2 text-sm [&_svg]:size-3.5"
        >
          <Pencil aria-hidden />
          Correct
          <Open aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 max-w-[calc(100vw-2rem)] rounded-lg p-1">
        <ActionMenu label="Correct this step">
          {items.map((item) => {
            const Icon = ICONS[item.kind];
            return (
              <ActionMenuItem
                key={item.kind}
                onSelect={() => {
                  setOpen(false);
                  onPick(item.kind);
                }}
              >
                <Icon aria-hidden />
                {item.label}
              </ActionMenuItem>
            );
          })}
        </ActionMenu>
      </PopoverContent>
    </Popover>
  );
}

const FORM_TITLES: Record<CorrectionKind, string> = {
  glossary: "Glossary entry",
  synonym: "Synonym on a field",
  measure: "New in the dataset",
  convention: "Default in your business context",
};

const CAUSES: Record<CorrectionKind, Cause> = {
  glossary: "glossary-missing",
  synonym: "field-metadata-thin",
  convention: "team-preference",
  measure: "model-gap",
};

/**
 * The fields a correction can point at, where each is defined: the chosen one
 * first, then the other readings. A field the query reaches through a
 * relationship (`events.account.plan`) is offered where it lives (`accounts.plan`).
 */
function fieldsFor(part: ReadingPart) {
  const chosen = part.home ?? part.field;
  const fields = [
    ...(chosen && chosen.split(".").length === 2 ? [chosen] : []),
    ...(part.alternatives ?? []).flatMap((alternative) =>
      alternative.id.startsWith("field:") ? [alternative.id.slice("field:".length)] : [],
    ),
  ];
  return [...new Set(fields)];
}

/**
 * The form for one correction, inside the step it corrects. Submitting saves
 * it (Editors) or sends it to the team (everyone else); `onStaged` hears of a
 * draft change so the panel can show where it went.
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
  const router = useRouter();
  const inDraft = useTraceDraft();
  const draft = useDraftChoice();
  // Beside this draft, "open" shows its editor; elsewhere it goes to the draft's page.
  const openIn = (draftId: string, href: string) =>
    inDraft && inDraft.draftId === draftId ? inDraft.onOpen() : router.push(href);
  const glossary = part.checks?.find((check) => check.source === "glossary" && check.found);
  const [existingTerm, existingMeaning] = (glossary?.detail ?? "").split(" = ");
  const fields = fieldsFor(part);
  const [term, setTerm] = useState(existingTerm || part.phrase || "");
  const [meaning, setMeaning] = useState(existingMeaning ?? "");
  const [field, setField] = useState(fields[0] ?? "");
  const [synonym, setSynonym] = useState(part.phrase ?? "");
  const [text, setText] = useState("");
  const [name, setName] = useState(part.phrase ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fix = ((): Fix | string => {
    if (kind === "glossary") {
      if (!term.trim() || !meaning.trim()) return "Say what the term means.";
      return {
        target: "glossary",
        term: term.trim(),
        meaning: meaning.trim(),
        ...(field ? { field } : {}),
      };
    }
    if (kind === "synonym") {
      const [fieldDataset, ...rest] = field.split(".");
      const fieldName = rest.join(".");
      if (!fieldDataset || !fieldName || !synonym.trim()) return "Pick a field and a synonym.";
      return {
        target: "field-metadata",
        dataset: fieldDataset,
        field: fieldName,
        synonyms: [synonym.trim()],
      };
    }
    if (kind === "convention") {
      if (!text.trim()) return "Say what the default should be.";
      return { target: "convention", text: text.trim() };
    }
    if (!name.trim() || !text.trim()) return "Name it and say how it's calculated.";
    return {
      target: "model",
      request: `Add a ${part.kind === "measure" ? "measure" : "field"} “${name.trim()}” to the ${dataset} dataset: ${text.trim()}${part.phrase ? ` It should answer questions about “${part.phrase}”.` : ""}`,
    };
  })();

  const submit = async () => {
    if (typeof fix === "string") {
      setError(fix);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (!editor) {
        await post("/api/assistant/corrections", {
          answerId,
          partId: part.id,
          note: `${FORM_TITLES[kind]} for ${quoted(part)}`,
          fix,
        });
        toast.success("Sent to your team", {
          description: "With this explanation attached.",
        });
        onCancel();
        return;
      }
      const chosen = await resolveDraft(draft);
      if (typeof chosen === "string") {
        setError(chosen);
        return;
      }
      const saved = await post<{
        draftId: string;
        draftName: string;
        applied: boolean;
        revision: number;
        request?: string;
      }>("/api/assistant/fixes", {
        answerId,
        partId: part.id,
        fix,
        cause: kind === "glossary" && glossary ? "glossary-wrong" : CAUSES[kind],
        draftId: chosen.draftId,
      });
      window.dispatchEvent(new Event("hypequery:drafts-refresh"));
      if (inDraft && inDraft.draftId === saved.draftId) inDraft.onChanged();
      const chatHref = `/chat?draft=${encodeURIComponent(saved.draftId)}`;
      if (fix.target === "model" && inDraft && inDraft.draftId === saved.draftId) {
        // Already here: the draft's own assistant builds it now.
        sendToChat({ message: saved.request ?? fix.request });
        toast.success(`Asked this draft's assistant in ${saved.draftName}`);
        onCancel();
        return;
      }
      if (fix.target === "model") {
        // A new measure needs the draft's assistant to write it: it starts when the draft opens.
        storeChatHandoff({
          draftId: saved.draftId,
          message: saved.request ?? fix.request,
          started: true,
        });
        toast.success(`Ready in draft ${saved.draftName}`, {
          description: "Open the draft and its assistant builds it.",
          action: { label: "Open draft", onClick: () => router.push(chatHref) },
        });
        onCancel();
        return;
      }
      onStaged({
        draftId: saved.draftId,
        draftName: saved.draftName,
        fix,
        revision: saved.revision,
      });
      toastSaved({
        draftName: saved.draftName,
        fix,
        open: () => openIn(saved.draftId, draftHrefFor(saved.draftId, fix, part.kind)),
        undo: async () => {
          const failed = await undoFix({
            answerId,
            draftId: saved.draftId,
            revision: saved.revision,
          });
          if (failed) toast.error("Couldn't undo it", { description: failed });
          else {
            toast.success(`Taken back out of ${saved.draftName}`);
            if (inDraft && inDraft.draftId === saved.draftId) inDraft.onChanged();
            onUndone();
          }
        },
      });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "That didn't work.");
    } finally {
      setBusy(false);
    }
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
        void submit();
      }}
    >
      <p className="text-sm font-medium">{FORM_TITLES[kind]}</p>
      {kind === "glossary" ? (
        <>
          <Field id={`${id}-term`} label="Term">
            <Input
              id={`${id}-term`}
              value={term}
              onChange={(event) => setTerm(event.target.value)}
            />
          </Field>
          <Field id={`${id}-meaning`} label="What it means">
            <Textarea
              id={`${id}-meaning`}
              rows={2}
              placeholder="Paid orders, after refunds"
              value={meaning}
              onChange={(event) => setMeaning(event.target.value)}
            />
          </Field>
        </>
      ) : null}
      {(kind === "glossary" || kind === "synonym") && fields.length ? (
        <Field id={`${id}-field`} label={kind === "glossary" ? "The field it means" : "Field"}>
          <Select value={field} onValueChange={setField}>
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
            value={synonym}
            onChange={(event) => setSynonym(event.target.value)}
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
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        </Field>
      ) : null}
      {kind === "measure" ? (
        <>
          <Field id={`${id}-name`} label="Name">
            <Input
              id={`${id}-name`}
              value={name}
              onChange={(event) => setName(event.target.value)}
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
              value={text}
              onChange={(event) => setText(event.target.value)}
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
          loading={busy}
          disabled={busy || (editor && draft.drafts === null)}
        >
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}

type Preview = { before: number | null; after: number | null } | null;

/**
 * Where a correction went: the change, the number before and after on
 * Production, and the way into the draft: to the change itself, to edit it
 * there, or to review and publish the draft. Undo while nothing came after it.
 */
export function DraftStatus({
  answerId,
  partId,
  partKind,
  staged,
  status,
  onReanswer,
  onUndone,
}: {
  answerId: string;
  partId?: string | undefined;
  /** The corrected part's kind, so Open draft lands on its dataset page. */
  partKind?: string | undefined;
  staged: StagedCorrection;
  /** The correction's line, e.g. "Correction #3 · in draft fix-revenue". */
  status?: string | undefined;
  onReanswer?: (() => void) | undefined;
  onUndone?: (() => void) | undefined;
}) {
  const router = useRouter();
  const inDraft = useTraceDraft();
  const [undoing, setUndoing] = useState(false);
  const undo =
    staged.revision !== undefined && onUndone
      ? async () => {
          setUndoing(true);
          const failed = await undoFix({
            answerId,
            draftId: staged.draftId,
            revision: staged.revision!,
          });
          setUndoing(false);
          if (failed) toast.error("Couldn't undo it", { description: failed });
          else {
            if (inDraft && inDraft.draftId === staged.draftId) inDraft.onChanged();
            onUndone();
          }
        }
      : undefined;
  const [preview, setPreview] = useState<{ of: string; value: Preview } | null>(null);
  const key = JSON.stringify([answerId, partId, staged.fix]);
  const previewable =
    staged.fix.target === "glossary"
      ? Boolean(staged.fix.field)
      : staged.fix.target !== "convention";
  useEffect(() => {
    if (!previewable) return;
    let live = true;
    post<{ preview?: Preview }>("/api/assistant/fixes/preview", {
      answerId,
      ...(partId ? { partId } : {}),
      fix: staged.fix,
    }).then(
      (body) => live && setPreview({ of: key, value: body.preview ?? null }),
      () => live && setPreview({ of: key, value: null }),
    );
    return () => {
      live = false;
    };
  }, [answerId, partId, staged.fix, key, previewable]);
  const shown = preview?.of === key ? preview.value : undefined;
  const diff = fixDiff(staged.fix);
  return (
    <section
      aria-label="Correction"
      data-slot="draft-status"
      className="flex flex-col gap-2 rounded-lg border border-accent/40 bg-card p-3 text-base"
    >
      <p className="text-xs text-muted-foreground">
        {status ?? `Correction · in draft${staged.draftName ? ` “${staged.draftName}”` : ""}`}
      </p>
      {diff.lines.length ? (
        <div className="rounded-md border border-border bg-bg-alt font-mono text-sm">
          <div className="border-b border-border px-2.5 py-1 text-muted-foreground">
            {diff.context}
          </div>
          {diff.lines.map((line) => (
            <div
              key={line}
              className={cn("px-2.5 py-1", line.startsWith("+") && "bg-success/10 text-success")}
            >
              {line}
            </div>
          ))}
        </div>
      ) : null}
      {previewable ? (
        <p data-slot="fix-preview" className="text-sm text-muted-foreground">
          Preview on Production{" "}
          {shown === undefined ? (
            "…"
          ) : shown && shown.before !== null && shown.after !== null ? (
            <>
              <span className="line-through">{number.format(shown.before)}</span> →{" "}
              <b className="text-foreground">{number.format(shown.after)}</b>
            </>
          ) : (
            "not available"
          )}
        </p>
      ) : null}
      {/* One next step; the rest in a menu. */}
      <div className="flex items-center justify-end gap-1">
        {onReanswer ? (
          <Button type="button" size="sm" onClick={onReanswer}>
            Re-answer with this
          </Button>
        ) : (
          <Button asChild size="sm">
            <Link href={draftReviewHref(staged.draftId)}>Review and publish</Link>
          </Button>
        )}
        <MoreActionsMenu label="More for this correction" width="w-52">
          <ActionMenuItem
            onSelect={() =>
              inDraft && inDraft.draftId === staged.draftId
                ? inDraft.onOpen()
                : router.push(draftHrefFor(staged.draftId, staged.fix, partKind))
            }
          >
            <OpenDraft aria-hidden />
            Open draft
          </ActionMenuItem>
          {onReanswer ? (
            <ActionMenuItem onSelect={() => router.push(draftReviewHref(staged.draftId))}>
              <Publish aria-hidden />
              Review and publish
            </ActionMenuItem>
          ) : null}
          {undo ? (
            <ActionMenuItem disabled={undoing} onSelect={() => void undo()}>
              <UndoIcon aria-hidden />
              {undoing ? "Undoing…" : "Undo"}
            </ActionMenuItem>
          ) : null}
        </MoreActionsMenu>
      </div>
    </section>
  );
}
