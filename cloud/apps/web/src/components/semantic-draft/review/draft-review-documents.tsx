"use client";

import { cn } from "@/lib/utils";
import type { DocumentChange } from "@/lib/semantic-draft/review/document-diff";
import type { ChangeKind } from "@/lib/semantic-draft/review/diff";
import { CHANGE_STYLES } from "./review-change-styles";

/** The document entries in the review's sidebar; `?doc=` names one. */
export const REVIEW_DOCUMENTS = [
  { id: "business", label: "Business context", item: "context" },
  { id: "kpis", label: "KPIs", item: "kpi" },
  { id: "glossary", label: "Glossary", item: "term" },
] as const satisfies readonly {
  id: string;
  label: string;
  item: DocumentChange["item"];
}[];
export type ReviewDocument = (typeof REVIEW_DOCUMENTS)[number];

/** The entries with changes among `changes`, each with its own. */
export function reviewDocuments(changes: readonly DocumentChange[]) {
  return REVIEW_DOCUMENTS.map((entry) => ({
    ...entry,
    changes: changes.filter((change) => change.item === entry.item),
  })).filter((entry) => entry.changes.length > 0);
}

/** One kind when every change is that kind, otherwise modified. */
export const overallChange = (changes: readonly { change: ChangeKind }[]): ChangeKind =>
  changes.every((change) => change.change === changes[0]?.change)
    ? (changes[0]?.change ?? "modified")
    : "modified";

/** A document's changes, Production against the draft, as the main view shows them. */
export function ReviewDocumentDetail({
  entry,
}: {
  entry: ReviewDocument & { changes: readonly DocumentChange[] };
}) {
  const change = overallChange(entry.changes);
  return (
    <>
      <div className="flex flex-wrap items-center gap-2.5">
        <span
          aria-label={change}
          className={`rounded-md px-2 py-1 font-mono ${CHANGE_STYLES[change].tone}`}
        >
          {CHANGE_STYLES[change].symbol}
        </span>
        <h2 className="min-w-0 text-lg font-semibold">{entry.label}</h2>
        <span className="text-base text-muted-foreground">
          document · {entry.changes.length} {entry.changes.length === 1 ? "change" : "changes"}
        </span>
      </div>
      <ul className="divide-y divide-border">
        {entry.changes.map((item) => (
          <li
            key={`${item.reordered ? "order" : "entry"}:${item.name}`}
            className="flex items-start gap-2.5 py-2.5"
          >
            <span
              aria-label={item.change}
              className={`flex size-6 shrink-0 items-center justify-center rounded-md font-mono text-base ${CHANGE_STYLES[item.change].tone}`}
            >
              {CHANGE_STYLES[item.change].symbol}
            </span>
            <div className="min-w-0 flex-1 space-y-1">
              <p className="text-base font-medium">
                {item.name}
                {item.reordered ? (
                  <span className="font-normal text-muted-foreground"> · reordered</span>
                ) : null}
              </p>
              {item.change === "modified" && item.before ? (
                <p className="whitespace-pre-wrap break-words rounded bg-destructive/10 px-2 py-1 text-base text-destructive line-through decoration-destructive/50">
                  {item.before}
                </p>
              ) : null}
              {(item.after ?? item.before) ? (
                <p
                  className={cn(
                    "whitespace-pre-wrap break-words rounded px-2 py-1 text-base",
                    item.change === "removed"
                      ? "bg-destructive/10 text-destructive line-through decoration-destructive/50"
                      : "bg-success/10 text-emerald-800 dark:text-emerald-300",
                  )}
                >
                  {item.after ?? item.before}
                </p>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}
