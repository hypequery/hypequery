"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useUnsavedChangesGuard } from "@/components/semantic-draft/use-unsaved-changes-guard";
import { Button } from "@/components/ui/button";
import { DocumentSkeleton } from "@/components/ui/document-skeleton";
import { ErrorNotice } from "@/components/ui/error-notice";
import { PageContent, PageHeader } from "@/components/ui/page-section";
import { SearchInput } from "@/components/ui/search-input";
import { Textarea } from "@/components/ui/textarea";
import { errorMessage } from "@/lib/client/error-message";
import { useLoaded } from "@/lib/client/use-loaded";
import { FormStatus } from "@/components/ui/form-status";
import { customerAccessApi } from "@/lib/customer-access/client";
import { customerContextApi } from "@/lib/customer-context/client";
import {
  MAX_CONTEXT_NOTE_CHARACTERS,
  noteLength,
  sanitizeContextNote,
} from "@/lib/customer-context/note";
import { cn } from "@/lib/utils";
import {
  ALL_CUSTOMERS,
  STARTERS,
  insertStarter,
  tenantLayer,
  tenantOf,
  type LayerKey,
} from "./context-model";

/** The customers, the all-customers note, and which customers have a note of their own. */
async function readNotes() {
  const [customers, { note, tenantsWithNotes }] = await Promise.all([
    customerAccessApi.customers(),
    customerContextApi.overview(),
  ]);
  return { customers, note, tenantsWithNotes };
}

const INHERITS = "Inherits the all-customers note";

/**
 * Settings › Customer access › Context (decision 0024 §6): the notes your
 * customers' assistant reads, in two layers. Left, the layers; right, the
 * editor for the chosen one. A customer's note adds to the all-customers
 * note; the assistant gets both.
 */
export function CustomerContextPage({
  canManage,
  initialCustomer,
}: {
  /** Write notes (`embed:manage`); otherwise the page is read-only. */
  canManage: boolean;
  /** `?customer=<id>`: open that customer's note. */
  initialCustomer: string | null;
}) {
  const {
    data: overview,
    setData: setOverview,
    error: loadError,
    reload,
  } = useLoaded(readNotes, { fallback: "Could not load the notes." });
  const customers = overview?.customers;
  const savedAll = overview?.note ?? null;
  /** Saved notes of customers opened so far; undefined while loading. */
  const [savedNotes, setSavedNotes] = useState<Record<string, string | null>>({});
  /** Typed, unsaved text per layer, so switching layers never loses it. */
  const [drafts, setDrafts] = useState<Partial<Record<LayerKey, string>>>({});
  /** Why a customer's note couldn't be read, until it's tried again. */
  const [noteErrors, setNoteErrors] = useState<Record<string, string>>({});
  const [selected, setSelected] = useState<LayerKey>(
    initialCustomer ? tenantLayer(initialCustomer) : ALL_CUSTOMERS,
  );
  const [query, setQuery] = useState("");
  const [saving, setSaving] = useState<LayerKey | null>(null);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const editor = useRef<HTMLTextAreaElement>(null);

  // Typed text that isn't saved yet: warn before leaving the page.
  const anyUnsaved = Object.entries(drafts).some(([key, text]) => {
    const tenant = tenantOf(key as LayerKey);
    const current = tenant === null ? savedAll : savedNotes[tenant];
    return current !== undefined && text !== (current ?? "");
  });
  // A reload or closing the tab (the browser's prompt) and in-app links such as the sidebar (a confirm).
  useUnsavedChangesGuard(anyUnsaved && canManage);

  const selectedTenant = tenantOf(selected);

  // Each customer's saved note is read once, when it's opened.
  useEffect(() => {
    if (!selectedTenant || selectedTenant in savedNotes || selectedTenant in noteErrors) return;
    let active = true;
    customerContextApi.customerNote(selectedTenant).then(
      (note) => {
        if (active) setSavedNotes((current) => ({ ...current, [selectedTenant]: note }));
      },
      (failure: unknown) => {
        if (active)
          setNoteErrors((current) => ({
            ...current,
            [selectedTenant]: errorMessage(failure, "Could not load the customer's note."),
          }));
      },
    );
    return () => {
      active = false;
    };
  }, [selectedTenant, savedNotes, noteErrors]);
  const noteError = selectedTenant ? noteErrors[selectedTenant] : undefined;
  /** Forgets the failure, so the effect above reads the note again. */
  const retryNote = (tenant: string) =>
    setNoteErrors((current) =>
      Object.fromEntries(Object.entries(current).filter(([id]) => id !== tenant)),
    );

  const savedOf = useCallback(
    (key: LayerKey): string | null | undefined => {
      const tenant = tenantOf(key);
      return tenant === null ? savedAll : savedNotes[tenant];
    },
    [savedAll, savedNotes],
  );
  const saved = savedOf(selected);
  const draft = drafts[selected] ?? saved ?? "";
  const dirty = saved !== undefined && draft !== (saved ?? "");
  const length = noteLength(draft);
  const tooLong = length > MAX_CONTEXT_NOTE_CHARACTERS;

  const byId = useMemo(
    () => new Map((customers ?? []).map((customer) => [customer.id, customer])),
    [customers],
  );
  const visible = useMemo(() => {
    const term = query.trim().toLowerCase();
    return (customers ?? []).filter(
      (customer) =>
        !term ||
        customer.displayName.toLowerCase().includes(term) ||
        customer.tenantKey.toLowerCase().includes(term),
    );
  }, [customers, query]);

  const save = useCallback(
    async (key: LayerKey) => {
      const text = drafts[key];
      const current = savedOf(key);
      if (!canManage || text === undefined || current === undefined || text === (current ?? "")) {
        return;
      }
      const checked = sanitizeContextNote(text);
      if (!checked.ok) {
        setStatus({
          ok: false,
          text: `Not saved: over ${MAX_CONTEXT_NOTE_CHARACTERS.toLocaleString("en-US")} characters.`,
        });
        return;
      }
      setSaving(key);
      setStatus(null);
      const tenant = tenantOf(key);
      try {
        const note =
          tenant === null
            ? await customerContextApi.saveAllCustomers(text)
            : await customerContextApi.saveCustomer(tenant, text);
        if (tenant !== null) setSavedNotes((notes) => ({ ...notes, [tenant]: note }));
        setOverview((current) => {
          if (!current) return current;
          if (tenant === null) return { ...current, note };
          const others = current.tenantsWithNotes.filter((id) => id !== tenant);
          return { ...current, tenantsWithNotes: note ? [...others, tenant] : others };
        });
        // What was saved is what's shown, unless more was typed meanwhile.
        setDrafts((all) => {
          if (all[key] !== text) return all;
          const rest = { ...all };
          delete rest[key];
          return rest;
        });
        // Only a redaction is worth a line: the save state already says "Saved".
        if (checked.redacted.length) setStatus({ ok: true, text: "Credential redacted." });
      } catch (failure) {
        setStatus({ ok: false, text: errorMessage(failure, "Could not save the note.") });
      } finally {
        setSaving(null);
      }
    },
    [canManage, drafts, savedOf, setOverview],
  );

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      void save(selected);
    }
  }

  function select(key: LayerKey) {
    setSelected(key);
    setStatus(null);
    const tenant = tenantOf(key);
    const url = new URL(window.location.href);
    if (tenant) url.searchParams.set("customer", tenant);
    else url.searchParams.delete("customer");
    window.history.replaceState(window.history.state, "", url);
  }

  function addStarter(text: string) {
    setDrafts((all) => ({ ...all, [selected]: insertStarter(draft, text) }));
    editor.current?.focus();
  }

  if (!customers) {
    return (
      <PageContent>
        <ContextHeader />
        {loadError ? (
          <ErrorNotice message={loadError} onRetry={() => void reload()} />
        ) : (
          <DocumentSkeleton label="Loading notes" rows={4} />
        )}
      </PageContent>
    );
  }

  const selectedCustomer = selectedTenant ? byId.get(selectedTenant) : undefined;
  const starters = selected === ALL_CUSTOMERS ? STARTERS.all : STARTERS.customer;

  return (
    <PageContent>
      <ContextHeader />
      <div className="grid gap-6 lg:grid-cols-[15rem_minmax(0,1fr)]">
        <nav aria-label="Layers" className="space-y-3">
          <LayerButton
            active={selected === ALL_CUSTOMERS}
            label="All customers"
            hasNote={Boolean(savedAll)}
            unsaved={drafts.all !== undefined && drafts.all !== (savedAll ?? "")}
            onSelect={() => select(ALL_CUSTOMERS)}
          />
          <div className="space-y-2">
            <p className="text-sm font-medium text-muted-foreground">Customers</p>
            {customers.length > 6 ? (
              <SearchInput
                aria-label="Search customers"
                placeholder="Search customers"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            ) : null}
            <ul className="max-h-[28rem] space-y-0.5 overflow-y-auto" aria-label="Customers">
              {visible.map((customer) => {
                const key = tenantLayer(customer.id);
                return (
                  <li key={customer.id}>
                    <LayerButton
                      active={selected === key}
                      label={customer.displayName}
                      // The ID only when it says something the name doesn't.
                      {...(customer.tenantKey !== customer.displayName
                        ? { detail: customer.tenantKey }
                        : {})}
                      mono
                      hasNote={overview.tenantsWithNotes.includes(customer.id)}
                      unsaved={
                        drafts[key] !== undefined && drafts[key] !== (savedNotes[customer.id] ?? "")
                      }
                      onSelect={() => select(key)}
                    />
                  </li>
                );
              })}
              {customers.length === 0 ? (
                <li className="px-2 text-base text-text-dim">No customers yet.</li>
              ) : visible.length === 0 ? (
                <li className="px-2 text-base text-text-dim">No customers match.</li>
              ) : null}
            </ul>
          </div>
        </nav>

        <div className="min-w-0 max-w-3xl">
          <section aria-labelledby="context-editor-heading" className="min-w-0 space-y-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 id="context-editor-heading" className="text-lg font-semibold text-foreground">
                {selected === ALL_CUSTOMERS
                  ? "All customers"
                  : (selectedCustomer?.displayName ?? "Customer")}
                {selectedCustomer && selectedCustomer.tenantKey !== selectedCustomer.displayName ? (
                  <span className="ml-2 font-mono text-base font-normal text-text-dim">
                    {selectedCustomer.tenantKey}
                  </span>
                ) : null}
              </h2>
              <SaveState saving={saving === selected} dirty={dirty} canManage={canManage} />
            </div>
            {selected !== ALL_CUSTOMERS && saved === null ? (
              <p className="text-base text-muted-foreground" role="note">
                {INHERITS}
              </p>
            ) : null}
            {saved === undefined && selectedTenant && noteError ? (
              <ErrorNotice message={noteError} onRetry={() => retryNote(selectedTenant)} />
            ) : saved === undefined ? (
              <DocumentSkeleton label="Loading the note" rows={3} />
            ) : (
              <>
                <Textarea
                  ref={editor}
                  aria-label={
                    selected === ALL_CUSTOMERS
                      ? "Note for all customers"
                      : `Note for ${selectedCustomer?.displayName ?? "this customer"}`
                  }
                  className="min-h-64 font-mono text-sm leading-relaxed"
                  value={draft}
                  readOnly={!canManage}
                  aria-keyshortcuts="Meta+S"
                  placeholder={
                    !canManage
                      ? "No note"
                      : selected === ALL_CUSTOMERS
                        ? "What's true for every customer, e.g. revenue is net of refunds; weeks start on Monday."
                        : `What's true for ${selectedCustomer?.displayName ?? "this customer"} only, e.g. their fiscal year starts in April.`
                  }
                  onChange={(event) =>
                    setDrafts((all) => ({ ...all, [selected]: event.target.value }))
                  }
                  onBlur={() => void save(selected)}
                  onKeyDown={onKeyDown}
                />
                <span
                  className={cn("block text-sm", tooLong ? "text-destructive" : "text-text-dim")}
                  aria-label="Characters"
                  aria-live="polite"
                >
                  {length.toLocaleString("en-US")} /{" "}
                  {MAX_CONTEXT_NOTE_CHARACTERS.toLocaleString("en-US")}
                </span>
                <FormStatus
                  error={status?.ok === false ? status.text : null}
                  success={status?.ok ? status.text : null}
                />
                {canManage && !saved ? (
                  <div className="space-y-2">
                    <p className="text-sm font-medium text-muted-foreground">Start from</p>
                    <div className="flex flex-wrap gap-2">
                      {starters.map((starter) => (
                        <Button
                          key={starter.label}
                          type="button"
                          size="sm"
                          variant="outline"
                          title={starter.text}
                          // Keep the editor's focus, so a click doesn't save half a note.
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={() => addStarter(starter.text)}
                        >
                          {starter.label}
                        </Button>
                      ))}
                    </div>
                  </div>
                ) : null}
              </>
            )}
          </section>
        </div>
      </div>
    </PageContent>
  );
}

function ContextHeader() {
  return (
    <PageHeader
      title="Context"
      description="Background the assistant reads before answering your customers' users: what your terms mean and how your business works. A customer's own note adds to the note for all customers."
    />
  );
}

function LayerButton({
  active,
  label,
  detail,
  mono = false,
  hasNote,
  unsaved,
  onSelect,
}: {
  active: boolean;
  label: string;
  detail?: string;
  mono?: boolean;
  hasNote: boolean;
  unsaved: boolean;
  onSelect: () => void;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="default"
      aria-current={active ? "true" : undefined}
      onClick={onSelect}
      className={cn(
        "h-auto w-full justify-start gap-2 px-2 py-1.5 text-left font-normal",
        active && "bg-accent-soft",
      )}
    >
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{label}</span>
        {detail ? (
          <span className={cn("block truncate text-sm text-text-dim", mono && "font-mono")}>
            {detail}
          </span>
        ) : null}
      </span>
      {unsaved ? <span className="text-sm text-text-dim">Unsaved</span> : null}
      {hasNote ? (
        <span
          aria-label="Has a note"
          title="Has a note"
          className="size-2 shrink-0 rounded-full bg-accent"
        />
      ) : null}
    </Button>
  );
}

function SaveState({
  saving,
  dirty,
  canManage,
}: {
  saving: boolean;
  dirty: boolean;
  canManage: boolean;
}) {
  if (!canManage) return <span className="text-sm text-text-dim">Read-only</span>;
  if (saving) return <span className="text-sm text-text-dim">Saving…</span>;
  if (dirty)
    return (
      <span className="flex items-center gap-1.5 text-sm text-foreground">
        <span aria-hidden className="size-1.5 rounded-full bg-amber-500" />
        Unsaved
      </span>
    );
  return <span className="text-sm text-text-dim">Saved</span>;
}
