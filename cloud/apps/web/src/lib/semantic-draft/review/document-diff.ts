import type { BusinessProfile } from "../draft/business-profile";
import type { DraftDocument } from "../documents/document-writes";
import type { ChangeKind } from "./diff";

/** One change to the documents a publish carries in `business-context.json`. */
export type DocumentChange = {
  readonly document: DraftDocument;
  readonly item: "context" | "kpi" | "term";
  /** The context field's label, the KPI's name or the glossary term. */
  readonly name: string;
  readonly change: ChangeKind;
  readonly before?: string;
  readonly after?: string;
  /**
   * The entries kept their text but moved: the document keeps author order, so a reorder
   * changes what publishes. `before` and `after` list the names in each order.
   */
  readonly reordered?: true;
};

export type DocumentDiff = {
  readonly changes: readonly DocumentChange[];
  readonly summary: { readonly added: number; readonly modified: number; readonly removed: number };
};

/** The business context's own fields, in the order the document shows them. */
const CONTEXT_FIELDS = [
  ["summary", "Summary"],
  ["industry", "Industry"],
  ["businessModel", "Business model"],
  ["customers", "Customers"],
  ["audience", "Audience"],
  ["goals", "Goals"],
  ["conventions", "Conventions"],
  ["caveats", "Caveats"],
] as const satisfies readonly (readonly [keyof BusinessProfile, string])[];

const textOf = (value: string | readonly string[] | undefined) => {
  const lines = (typeof value === "string" ? [value] : (value ?? []))
    .map((line) => line.trim())
    .filter(Boolean);
  return lines.length ? lines.join("\n") : undefined;
};

const changeOf = (before: string | undefined, after: string | undefined): ChangeKind | null =>
  before === after
    ? null
    : before === undefined
      ? "added"
      : after === undefined
        ? "removed"
        : "modified";

/** Named entries by trimmed, case-insensitive name, as the glossary matches terms. */
function entries(list: readonly { name: string; text: string }[] | undefined) {
  const map = new Map<string, { name: string; text: string }>();
  for (const entry of list ?? []) {
    const name = entry.name.trim();
    if (name) map.set(name.toLocaleLowerCase(), { name, text: entry.text.trim() });
  }
  return map;
}

function diffEntries(
  document: DraftDocument,
  item: "kpi" | "term",
  beforeList: readonly { name: string; text: string }[] | undefined,
  afterList: readonly { name: string; text: string }[] | undefined,
): DocumentChange[] {
  const before = entries(beforeList);
  const after = entries(afterList);
  const changes: DocumentChange[] = [];
  for (const key of new Set([...after.keys(), ...before.keys()])) {
    const was = before.get(key);
    const now = after.get(key);
    const change = changeOf(was?.text, now?.text);
    if (!change && was?.name === now?.name) continue;
    changes.push({
      document,
      item,
      name: (now ?? was)!.name,
      change: change ?? "modified",
      ...(was ? { before: was.text } : {}),
      ...(now ? { after: now.text } : {}),
    });
  }
  changes.sort((a, b) => a.name.localeCompare(b.name));
  // The entries both sides have, in each side's order. Additions and removals don't count
  // as a move; only a change in the order of what stays does. Never sorted to hide it:
  // the published document's identity follows author order.
  const kept = (map: Map<string, { name: string }>, other: Map<string, unknown>) =>
    [...map.keys()].filter((key) => other.has(key));
  const wasOrder = kept(before, after);
  const nowOrder = kept(after, before);
  if (wasOrder.some((key, index) => nowOrder[index] !== key)) {
    const names = (order: string[], map: Map<string, { name: string }>) =>
      order.map((key) => map.get(key)!.name).join("\n");
    changes.push({
      document,
      item,
      name: item === "kpi" ? "KPI order" : "Term order",
      change: "modified",
      reordered: true,
      before: names(wasOrder, before),
      after: names(nowOrder, after),
    });
  }
  return changes;
}

/**
 * What a publish changes in the model's documents: the live release's business
 * context (empty before the first publish, so everything is added) against
 * the draft's. Blank text counts as absent, as in the published document.
 */
export function diffBusinessProfiles(
  before: BusinessProfile,
  after: BusinessProfile,
): DocumentDiff {
  const context: DocumentChange[] = [];
  for (const [field, label] of CONTEXT_FIELDS) {
    const was = textOf(before[field]);
    const now = textOf(after[field]);
    const change = changeOf(was, now);
    if (!change) continue;
    context.push({
      document: "business",
      item: "context",
      name: label,
      change,
      ...(was !== undefined ? { before: was } : {}),
      ...(now !== undefined ? { after: now } : {}),
    });
  }
  const kpis = (profile: BusinessProfile) =>
    profile.kpis?.map((kpi) => ({ name: kpi.name, text: kpi.definition }));
  const terms = (profile: BusinessProfile) =>
    profile.glossary?.map((term) => ({ name: term.term, text: term.meaning }));
  const changes = [
    ...context,
    ...diffEntries("business", "kpi", kpis(before), kpis(after)),
    ...diffEntries("glossary", "term", terms(before), terms(after)),
  ];
  const count = (kind: ChangeKind) => changes.filter((change) => change.change === kind).length;
  return {
    changes,
    summary: { added: count("added"), modified: count("modified"), removed: count("removed") },
  };
}
