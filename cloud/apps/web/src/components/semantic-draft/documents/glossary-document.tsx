"use client";
import { useState } from "react";
import type { ProtocolDeploymentDatasetAnyVersion } from "@hypequery/protocol";
import { SearchInput } from "@/components/ui/search-input";
import { Button } from "@/components/ui/button";
import { sendToChat, tellMessage } from "@/lib/semantic-draft/client/chat-events";
import { glossaryEntries, sameMeaning } from "@/lib/semantic-draft/documents/documents";
import type { BusinessProfile } from "@/lib/semantic-draft/draft/business-profile";
import { EditablePairs, type Pair } from "./editable-pairs";
import { SaveState } from "./save-state";
import { useProfileAutosave } from "./use-profile-autosave";

type Entry = ReturnType<typeof glossaryEntries>[number];
type Definition = Entry["definitions"][number];
type Source = Definition["sources"][number];

const Badge = ({ tone, children }: { tone: "warning" | "muted"; children: string }) => (
  <span
    className={
      tone === "warning"
        ? "rounded-full bg-warning/10 px-2 py-0.5 text-xs text-warning"
        : "rounded-full bg-bg-alt px-2 py-0.5 text-xs text-text-dim"
    }
  >
    {children}
  </span>
);

const Action = ({ onClick, children }: { onClick: () => void; children: string }) => (
  <Button
    type="button"
    size="sm"
    variant="ghost"
    className="h-6 px-1.5 text-sm text-text-dim hover:text-text"
    onClick={onClick}
  >
    {children}
  </Button>
);

const fieldName = (source: Extract<Source, { from: "field" }>) =>
  `${source.dataset}.${source.name}`;

/** Where a definition is written, as the reader sees it. */
function SourceLabel({ source }: { source: Source }) {
  if (source.from === "glossary") return <>This glossary</>;
  if (source.from === "kpi") return <>KPI</>;
  return <code className="rounded bg-bg-alt px-1 text-xs">{fieldName(source)}</code>;
}

/** Asks the assistant to bring a field's description in line with the glossary's definition. */
const fieldMatchRequest = (
  term: string,
  own: string,
  source: Extract<Source, { from: "field" }>,
  theirs: string,
) => ({
  message: tellMessage(
    `the glossary term "${term}"`,
    [
      `The glossary defines it as: ${own}`,
      `The ${source.kind} ${fieldName(source)} describes it differently: ${theirs}`,
      `Update the description of ${fieldName(source)} to match the glossary. If the ${source.kind} really computes something different, tell me what it computes instead and change nothing.`,
    ].join("\n"),
  ),
  displayText: `Make ${fieldName(source)} match the glossary's "${term}".`,
});

/** What a term's actions can change: its own definition here, its KPI, or the model through chat. */
export type TermActions = {
  /** Make this glossary term's definition read `meaning`. */
  useMeaning: (meaning: string) => void;
  /** Make the KPI of the same name read `meaning`. */
  matchKpi: (meaning: string) => void;
};

/**
 * The definitions a term has, each with where it's written, and a way to
 * settle on one: take it as the glossary's wording, or bring the KPI or a
 * model field in line with the glossary (a field changes through chat, where
 * the assistant checks the edit like any other).
 */
function Definitions({
  entry,
  own,
  actions,
}: {
  entry: Entry;
  own: string;
  actions?: TermActions;
}) {
  const mine = sameMeaning(own);
  return (
    <div className="w-full space-y-2 border-l-2 border-warning/40 pl-3">
      <p className="text-base text-warning">
        Defined {entry.definitions.length} ways. Pick the one that&apos;s right.
      </p>
      {entry.definitions.map((definition: Definition) => {
        const isMine = Boolean(mine) && sameMeaning(definition.text) === mine;
        return (
          <div key={definition.text} className="space-y-0.5">
            <p className="flex flex-wrap items-center gap-1 text-xs text-text-dim">
              {definition.sources.map((source, index) => (
                <span key={index} className="inline-flex items-center gap-1">
                  {index ? <span aria-hidden>·</span> : null}
                  <SourceLabel source={source} />
                </span>
              ))}
            </p>
            <p className="text-base">{definition.text}</p>
            {actions ? (
              <div className="-mx-1.5 flex flex-wrap gap-1">
                {isMine ? null : (
                  <Action onClick={() => actions.useMeaning(definition.text)}>
                    Use this wording
                  </Action>
                )}
                {isMine
                  ? entry.definitions
                      .filter((other) => sameMeaning(other.text) !== mine)
                      .flatMap((other) =>
                        other.sources.map((source) => ({ source, text: other.text })),
                      )
                      .map(({ source, text }) =>
                        source.from === "kpi" ? (
                          <Action key="kpi" onClick={() => actions.matchKpi(own)}>
                            Update the KPI to match
                          </Action>
                        ) : source.from === "field" ? (
                          <Action
                            key={`field:${fieldName(source)}`}
                            onClick={() =>
                              sendToChat(fieldMatchRequest(entry.term, own, source, text))
                            }
                          >
                            {`Update ${fieldName(source)} in chat`}
                          </Action>
                        ) : null,
                      )
                  : null}
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

/** Where a term lives in the model, and what to do when it needs a decision or a field. */
function TermNotes({
  entry,
  own,
  actions,
}: {
  entry?: Entry;
  own: string;
  /** Unset when read-only. */
  actions?: TermActions;
}) {
  if (!entry) return null;
  const missing = entry.undefined;
  const subject = entry.kpi ? `the KPI "${entry.term}"` : `the glossary term "${entry.term}"`;
  return (
    <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
      {entry.ambiguous ? <Badge tone="warning">Needs a decision</Badge> : null}
      {missing ? (
        <Badge tone={entry.kpi ? "warning" : "muted"}>
          {entry.kpi ? "No measure yet" : "Not linked to a field"}
        </Badge>
      ) : null}
      {entry.alsoCalled.map((name) => (
        <Badge key={`alias:${name}`} tone="muted">{`Also “${name}”`}</Badge>
      ))}
      {entry.fields.map((field) => (
        <code
          key={`${field.dataset}.${field.name}`}
          className="rounded bg-bg-alt px-1.5 py-0.5 text-xs text-text-dim"
          title={`${field.kind} in ${field.dataset}`}
        >
          {field.dataset}.{field.name}
        </code>
      ))}
      {missing && actions ? (
        entry.kpi ? (
          <Action
            onClick={() =>
              sendToChat({
                message: tellMessage(
                  subject,
                  `It's defined as: ${own || "(no definition yet)"}\nNo measure implements it. Add one that does, or tell me what the data is missing.`,
                ),
                displayText: `Add a measure for "${entry.term}".`,
              })
            }
          >
            Add a measure in chat
          </Action>
        ) : (
          <Action
            onClick={() =>
              sendToChat({
                message: tellMessage(
                  subject,
                  `It's defined as: ${own || "(no definition yet)"}\nIf a measure or dimension implements it, add "${entry.term}" to that field's synonyms. If it's a rule other measures apply (a filter, say) rather than a field of its own, tell me so and leave the model as it is.`,
                ),
                displayText: `Link "${entry.term}" to a field.`,
              })
            }
          >
            Link to a field in chat
          </Action>
        )
      ) : null}
      {entry.ambiguous ? <Definitions entry={entry} own={own} actions={actions} /> : null}
    </div>
  );
}

const key = (text: string) => text.trim().toLocaleLowerCase();

/**
 * Your team's own terms, written in place like the business context: each
 * term over what it means, with where it lives in the model. Search appears
 * once the list is long.
 */
export function GlossaryDocument({
  profile,
  datasets,
  onSaveProfile,
}: {
  profile: BusinessProfile;
  datasets: readonly ProtocolDeploymentDatasetAnyVersion[];
  /** Unset when the document is read-only (a published version). */
  onSaveProfile?: (profile: BusinessProfile) => Promise<string | null>;
}) {
  const readOnly = !onSaveProfile;
  const autosave = useProfileAutosave(profile, onSaveProfile);
  const [query, setQuery] = useState("");
  const entries = glossaryEntries(profile, datasets);
  const terms: Pair[] = (profile.glossary ?? []).map((term) => ({
    name: term.term,
    detail: term.meaning,
  }));
  const termActions = (term: string): TermActions => ({
    useMeaning: (meaning) =>
      autosave.save({
        glossary: (profile.glossary ?? []).map((entry) =>
          key(entry.term) === key(term) ? { ...entry, meaning } : entry,
        ),
      }),
    matchKpi: (meaning) =>
      autosave.save({
        kpis: (profile.kpis ?? []).map((kpi) =>
          key(kpi.name) === key(term) ? { ...kpi, definition: meaning } : kpi,
        ),
      }),
  });
  const needle = key(query);
  const matches = (term: Pair) =>
    [term.name, term.detail].some((text) => key(text).includes(needle));
  const shown = needle ? terms.filter(matches) : terms;
  return (
    <article className="w-full max-w-2xl space-y-4 pb-6">
      <header className="space-y-1">
        <div className="flex items-baseline gap-3">
          <h2 className="text-xl font-semibold">Glossary</h2>
          <span className="ml-auto">
            <SaveState status={autosave.status} onRetry={autosave.retry} />
          </span>
        </div>
        <p className="text-base text-text-dim">
          The words your team uses and what each means here
          {readOnly ? "." : "; click any term to change it."}
        </p>
      </header>
      {terms.length > 6 ? (
        <SearchInput
          aria-label="Search the glossary"
          placeholder="Search terms"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      ) : null}
      {needle && !shown.length ? <p className="text-text-dim">No term matches “{query}”.</p> : null}
      <EditablePairs
        saving={autosave.status.kind === "saving"}
        noun="term"
        readOnly={readOnly}
        rows={terms}
        visible={needle ? matches : undefined}
        namePlaceholder="Term, e.g. Active customer"
        detailPlaceholder="What it means here"
        emptyText="No terms recorded yet."
        below={(row) => (
          <TermNotes
            entry={entries.find((entry) => key(entry.term) === key(row.name))}
            own={row.detail}
            actions={readOnly ? undefined : termActions(row.name)}
          />
        )}
        onCommit={(rows) =>
          autosave.save({ glossary: rows.map((row) => ({ term: row.name, meaning: row.detail })) })
        }
      />
    </article>
  );
}
