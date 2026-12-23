import { tupleElementOfSource } from "@hypequery/onboard-engine/tuple-elements";
import type { ProtocolExpression } from "@hypequery/protocol";
import { mergeDefinition } from "@/lib/datasets/merge-measure";
import { SQL_SOURCE_LABEL } from "@/lib/datasets/dataset-source";
import { diffContracts, type ItemChange, type ItemKind } from "./diff";
import { measureEditOf } from "../contract/measure-input";
import {
  type AnyContract,
  type DraftContract,
  type DraftDataset,
  isDerivedMeasure,
  upgradeContract2To3,
} from "@/lib/contracts";

/**
 * Change sets in chat: what one assistant turn did to the draft, as
 * rows a person can read, edit or undo. Built on the semantic diff, so
 * the card, the header's unsaved count and Review & publish agree on what a
 * change is.
 */

/** Drafts are edited in the contract 3 shape; inputs of either version are upgraded. */
type Contract = DraftContract;
type Dataset = DraftDataset;

export type ChangeRow = {
  /** Stable within one change set: dataset, item kind and name. */
  readonly key: string;
  readonly change: ItemChange["change"];
  readonly item: ItemKind;
  /** "measure", "derived", "dimension", … as the card shows it. */
  readonly kind: string;
  readonly dataset: string;
  readonly name: string;
  /** Display name, e.g. `orders → customers` for a join. */
  readonly title: string;
  /** The definition after the change (before it, for a removal). */
  readonly detail: string;
  readonly breaking: boolean;
  readonly source: ItemChange;
};

export type ChangeSet = {
  readonly rows: readonly ChangeRow[];
  readonly datasets: readonly string[];
};

const COLLECTION = {
  dimension: "dimensions",
  measure: "measures",
  filter: "allowedFilters",
  relationship: "relationships",
} as const;

type Collection = (typeof COLLECTION)[keyof typeof COLLECTION];
type Named = { readonly name: string };

const RELATIONSHIP_KINDS: Record<string, string> = {
  belongsTo: "many-to-one",
  hasMany: "one-to-many",
  hasOne: "one-to-one",
};

function literalText(value: unknown): string {
  if (typeof value === "string") return `'${value}'`;
  if (typeof value === "object" && value !== null && "$hypequery" in value) {
    const tag = (value as { $hypequery: { values?: unknown[]; value?: unknown } }).$hypequery;
    if (Array.isArray(tag.values)) return `(${tag.values.map(literalText).join(", ")})`;
    return String(tag.value ?? "");
  }
  return String(value);
}

const OPERATOR_TEXT: Record<string, string> = {
  eq: "=",
  neq: "!=",
  gt: ">",
  gte: ">=",
  lt: "<",
  lte: "<=",
  in: "in",
  notIn: "not in",
  between: "between",
  like: "like",
};

function conditionText(filter: ProtocolExpression): string {
  if (filter.kind !== "comparison" || filter.left.kind !== "reference") return "a condition";
  // Null checks have no right side (RFC 0023): "churned_at is set".
  if (!("right" in filter))
    return `${filter.left.name} ${filter.operator === "isNull" ? "is not set" : "is set"}`;
  const right = filter.right.kind === "literal" ? literalText(filter.right.value) : "…";
  return `${filter.left.name} ${OPERATOR_TEXT[filter.operator] ?? filter.operator} ${right}`;
}

function itemOf(contract: Contract, change: ItemChange): Named | undefined {
  const dataset = contract.datasets.find((item) => item.name === change.dataset);
  if (!dataset || change.item === "dataset") return dataset;
  return (dataset[COLLECTION[change.item]] as readonly Named[]).find(
    (item) => item.name === change.name,
  );
}

function describe(item: Named, kind: ItemKind, change: ItemChange): [string, string, string] {
  switch (kind) {
    case "measure": {
      const measure = item as Dataset["measures"][number];
      if (isDerivedMeasure(measure))
        return ["derived", measure.name, measureEditOf(measure).formula];
      if ("measure" in measure)
        return [
          "kind" in measure ? String(measure.kind) : "measure",
          measure.name,
          `of ${measure.measure}`,
        ];
      const argument =
        measure.argField !== undefined
          ? `${measure.field}, ${measure.argField}`
          : measure.level !== undefined
            ? `${measure.field}, ${measure.level}`
            : measure.field;
      const where = measure.filters.length
        ? ` where ${measure.filters.map(conditionText).join(" and ")}`
        : "";
      const definition =
        measure.aggregation === "merge"
          ? mergeDefinition(measure.field, measure.stateFunction)
          : `${measure.aggregation}(${argument})`;
      return ["measure", measure.name, `${definition}${where}`];
    }
    case "dimension": {
      const dimension = item as Dataset["dimensions"][number];
      const source =
        dimension.source.kind === "column"
          ? dimension.source.column
          : (tupleElementOfSource(dimension.source, dimension.type) ?? "SQL expression");
      return ["dimension", dimension.name, `${source} · ${dimension.type}`];
    }
    case "filter": {
      const filter = item as Dataset["allowedFilters"][number];
      return ["filter", filter.name, `${filter.field} · ${filter.operators.join(", ")}`];
    }
    case "relationship": {
      const relationship = item as Dataset["relationships"][number];
      return [
        "relationship",
        `${change.dataset} → ${relationship.target}`,
        `${RELATIONSHIP_KINDS[relationship.kind] ?? relationship.kind} on ${relationship.from}`,
      ];
    }
    case "dataset": {
      const dataset = item as Dataset;
      const detail =
        change.change === "modified"
          ? change.fields.map((field) => field.field).join(", ")
          : typeof dataset.source === "string"
            ? `table ${dataset.source}`
            : SQL_SOURCE_LABEL;
      return ["dataset", dataset.name, detail];
    }
  }
}

export function changeSetOf(beforeInput: AnyContract, afterInput: AnyContract): ChangeSet {
  const before = upgradeContract2To3(beforeInput);
  const after = upgradeContract2To3(afterInput);
  const rows = diffContracts(before, after).changes.map((change): ChangeRow => {
    const item = itemOf(change.change === "removed" ? before : after, change);
    const [kind, title, detail] = item
      ? describe(item, change.item, change)
      : [change.item, change.name, ""];
    return {
      key: `${change.dataset}\n${change.item}\n${change.name}`,
      change: change.change,
      item: change.item,
      kind,
      dataset: change.dataset,
      name: change.name,
      title,
      detail,
      breaking: change.breaking,
      source: change,
    };
  });
  return { rows, datasets: [...new Set(rows.map((row) => row.dataset))] };
}

/** How many items differ: the header's "N unsaved changes". */
export function changeCount(before: AnyContract, after: AnyContract): number {
  const { summary } = diffContracts(before, after);
  return summary.added + summary.modified + summary.removed;
}

function withDataset(contract: Contract, name: string, next: Dataset | null): Contract {
  const index = contract.datasets.findIndex((dataset) => dataset.name === name);
  const datasets = [...contract.datasets];
  if (next === null) {
    if (index >= 0) datasets.splice(index, 1);
  } else if (index === -1) datasets.push(next);
  else datasets[index] = next;
  return { ...contract, datasets };
}

/**
 * Undoes one row of a change set on the current working copy, leaving every
 * other change, including later edits to other items, in place. Returns why
 * not when the item has changed shape since (the dataset is gone).
 */
export function revertChange(
  currentInput: AnyContract,
  beforeInput: AnyContract,
  row: ChangeRow,
): Contract | string {
  const current = upgradeContract2To3(currentInput);
  const before = upgradeContract2To3(beforeInput);
  const was = before.datasets.find((dataset) => dataset.name === row.dataset);
  const now = current.datasets.find((dataset) => dataset.name === row.dataset);
  if (row.item === "dataset") {
    if (row.change === "added") return withDataset(current, row.dataset, null);
    if (!was) return `Dataset "${row.dataset}" is not in the earlier version.`;
    if (row.change === "removed" || !now) return withDataset(current, row.dataset, was);
    // Dataset-level settings go back; its items keep their own changes.
    const restored = { ...was } as Record<string, unknown>;
    for (const collection of Object.values(COLLECTION))
      restored[collection] = now[collection as Collection];
    return withDataset(current, row.dataset, restored as unknown as Dataset);
  }
  if (!now) return `Dataset "${row.dataset}" is no longer in this draft.`;
  const collection = COLLECTION[row.item];
  const items = now[collection] as readonly Named[];
  const previous = was
    ? (was[collection] as readonly Named[]).find((item) => item.name === row.name)
    : undefined;
  let next: Named[];
  if (row.change === "added") next = items.filter((item) => item.name !== row.name);
  else if (!previous) return `"${row.name}" is not in the earlier version.`;
  else if (items.some((item) => item.name === row.name))
    next = items.map((item) => (item.name === row.name ? previous : item));
  else {
    // Put it back where it was, as far as the current list allows.
    const at = (was![collection] as readonly Named[]).indexOf(previous);
    next = [...items];
    next.splice(Math.min(at, next.length), 0, previous);
  }
  return withDataset(current, row.dataset, { ...now, [collection]: next } as Dataset);
}

/**
 * Applies one row of a proposed change set (`after` is the proposal) to the
 * current working copy, leaving every other item as it is. The counterpart of
 * `revertChange`, used when a member approves rows the assistant staged.
 */
export function applyChange(
  currentInput: AnyContract,
  afterInput: AnyContract,
  row: ChangeRow,
): Contract | string {
  const current = upgradeContract2To3(currentInput);
  const after = upgradeContract2To3(afterInput);
  const proposed = after.datasets.find((dataset) => dataset.name === row.dataset);
  const now = current.datasets.find((dataset) => dataset.name === row.dataset);
  if (row.item === "dataset") {
    if (row.change === "removed") return withDataset(current, row.dataset, null);
    if (!proposed) return `Dataset "${row.dataset}" is not in the proposal.`;
    if (row.change === "added" || !now) return withDataset(current, row.dataset, proposed);
    // Dataset-level settings come from the proposal; its items keep their own rows.
    const merged = { ...proposed } as Record<string, unknown>;
    for (const collection of Object.values(COLLECTION))
      merged[collection] = now[collection as Collection];
    return withDataset(current, row.dataset, merged as unknown as Dataset);
  }
  if (!now) return `Dataset "${row.dataset}" is not in this draft.`;
  const collection = COLLECTION[row.item];
  const items = now[collection] as readonly Named[];
  if (row.change === "removed")
    return withDataset(current, row.dataset, {
      ...now,
      [collection]: items.filter((item) => item.name !== row.name),
    } as Dataset);
  const listed = proposed ? (proposed[collection] as readonly Named[]) : [];
  const item = listed.find((candidate) => candidate.name === row.name);
  if (!item) return `"${row.name}" is not in the proposal.`;
  const next = items.some((candidate) => candidate.name === row.name)
    ? items.map((candidate) => (candidate.name === row.name ? item : candidate))
    : (() => {
        const at = listed.indexOf(item);
        const copy = [...items];
        copy.splice(Math.min(at, copy.length), 0, item);
        return copy;
      })();
  return withDataset(current, row.dataset, { ...now, [collection]: next } as Dataset);
}
