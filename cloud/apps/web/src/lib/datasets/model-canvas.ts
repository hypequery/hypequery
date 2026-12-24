import type { AnyDataset, AnyMeasure } from "@/lib/contracts";
import { isApproximateMeasure, measureKind } from "./contract-features";
import { sourceLabel } from "./dataset-source";

/**
 * Layout for the read-only Data Model canvas: datasets as boxes and
 * relationships as labelled edges. Pure and deterministic, so the same version
 * always draws the same picture and the layout can be tested without a DOM.
 *
 * A relationship and its inverse (`orders belongsTo customers` and
 * `customers hasMany orders`) describe one join, so they draw as one edge.
 * Edges run from the many side on the left to the one side on the right, and
 * columns follow the longest such path: facts on the left, lookups on the
 * right.
 */

export const NODE_WIDTH = 300;
export const NODE_HEIGHT = 92;
export const FIELD_TOP = 76;
export const FIELD_HEIGHT = 24;
const COLUMN_GAP = 160;
const ROW_GAP = 40;
export const PADDING = 24;

export type CanvasNode = {
  readonly name: string;
  /** The table the dataset reads, or `SQL source`. */
  readonly source: string;
  readonly measures: number;
  readonly dimensions: number;
  readonly timeField: string | null;
  readonly fields: readonly {
    name: string;
    type: string;
    column: string | null;
    kind: "dimension" | "measure" | "join";
  }[];
  readonly height: number;
  readonly x: number;
  readonly y: number;
};

export type CanvasEdge = {
  /** `left.key->right.key`, stable across versions. */
  readonly id: string;
  /** The side holding the foreign key: the many side, or the dependent side of a one-to-one. */
  readonly from: string;
  readonly to: string;
  readonly cardinality: "Many to one" | "One to one";
  /** `orders.customerId = customers.id`. */
  readonly join: string;
  readonly fromKey: string;
  readonly toKey: string;
  /** The relationship names on either side that declare this join. */
  readonly relationships: readonly string[];
  /** SVG path data. */
  readonly path: string;
  readonly labelX: number;
  readonly labelY: number;
};

export type CanvasLayout = {
  readonly nodes: readonly CanvasNode[];
  readonly edges: readonly CanvasEdge[];
  readonly width: number;
  readonly height: number;
};

type Join = {
  from: string;
  fromKey: string;
  to: string;
  toKey: string;
  cardinality: CanvasEdge["cardinality"];
  relationships: string[];
};

/** Every distinct join, normalised so the many side comes first. */
function joins(datasets: readonly AnyDataset[]): Join[] {
  const names = new Set(datasets.map((dataset) => dataset.name as string));
  const byId = new Map<string, Join>();
  for (const dataset of datasets) {
    for (const relationship of dataset.relationships) {
      const target = relationship.target as string;
      if (!names.has(target)) continue;
      // hasMany and hasOne are declared on the referenced side; flip them onto the
      // foreign-key side so each pairs with its inverse belongsTo as one join.
      const join: Omit<Join, "relationships"> =
        relationship.kind === "belongsTo"
          ? {
              from: dataset.name,
              fromKey: relationship.from,
              to: target,
              toKey: relationship.to,
              cardinality: "Many to one",
            }
          : {
              from: target,
              fromKey: relationship.to,
              to: dataset.name,
              toKey: relationship.from,
              cardinality: relationship.kind === "hasOne" ? "One to one" : "Many to one",
            };
      const id = `${join.from}.${join.fromKey}->${join.to}.${join.toKey}`;
      const existing = byId.get(id);
      if (existing) {
        existing.relationships.push(relationship.name);
        // The belongsTo side can't say the join is unique; a hasOne can.
        if (join.cardinality === "One to one") existing.cardinality = "One to one";
      } else byId.set(id, { ...join, relationships: [relationship.name] });
    }
  }
  return [...byId.values()].sort((a, b) =>
    `${a.from}.${a.fromKey}->${a.to}.${a.toKey}`.localeCompare(
      `${b.from}.${b.fromKey}->${b.to}.${b.toKey}`,
    ),
  );
}

/** Longest-path column per dataset; edges that would close a cycle are ignored for layering. */
function columns(names: readonly string[], edges: readonly Join[]): Map<string, number> {
  const outgoing = new Map(names.map((name) => [name, [] as string[]]));
  for (const edge of edges) if (edge.from !== edge.to) outgoing.get(edge.from)!.push(edge.to);

  const column = new Map<string, number>();
  const visiting = new Set<string>();
  // Depth from the far right: a dataset sits one column left of everything it points at.
  const depth = (name: string): number => {
    if (column.has(name)) return column.get(name)!;
    visiting.add(name);
    let deepest = 0;
    for (const next of outgoing.get(name)!) {
      if (visiting.has(next)) continue;
      deepest = Math.max(deepest, depth(next) + 1);
    }
    visiting.delete(name);
    column.set(name, deepest);
    return deepest;
  };
  for (const name of names) depth(name);

  const widest = Math.max(0, ...column.values());
  return new Map([...column].map(([name, value]) => [name, widest - value]));
}

function fieldY(node: CanvasNode, key: string) {
  const index = node.fields.findIndex((field) => field.name === key || field.column === key);
  return node.y + (index < 0 ? node.height / 2 : FIELD_TOP + index * FIELD_HEIGHT - 4);
}

export function edgeGeometry(from: CanvasNode, to: CanvasNode, fromKey: string, toKey: string) {
  if (from.name === to.name) {
    // A self-join loops off the right edge.
    const x = from.x + NODE_WIDTH;
    const top = fieldY(from, fromKey);
    const bottom = fieldY(to, toKey);
    return {
      path: `M ${x} ${top} C ${x + 56} ${top - 24}, ${x + 56} ${bottom + 24}, ${x} ${bottom}`,
      labelX: x + 48,
      labelY: (top + bottom) / 2,
    };
  }
  const forward = to.x > from.x;
  const startX = forward ? from.x + NODE_WIDTH : from.x;
  const endX = forward ? to.x : to.x + NODE_WIDTH;
  const startY = fieldY(from, fromKey);
  const endY = fieldY(to, toKey);
  if (from.x === to.x) {
    // Same column: bow out to the right.
    const bow = from.x + NODE_WIDTH + 56;
    return {
      path: `M ${from.x + NODE_WIDTH} ${startY} C ${bow} ${startY}, ${bow} ${endY}, ${to.x + NODE_WIDTH} ${endY}`,
      labelX: bow - 14,
      labelY: (startY + endY) / 2,
    };
  }
  const bend = (endX - startX) / 2;
  return {
    path: `M ${startX} ${startY} C ${startX + bend} ${startY}, ${endX - bend} ${endY}, ${endX} ${endY}`,
    labelX: (startX + endX) / 2,
    labelY: (startY + endY) / 2,
  };
}

/** A measure's type on its canvas row: its aggregation, or what kind of measure it is. */
function canvasMeasureType(measure: AnyMeasure): string {
  const kind = measureKind(measure);
  const type = kind === "aggregate" && "aggregation" in measure ? measure.aggregation : kind;
  return isApproximateMeasure(measure) && kind !== "aggregate" ? `${type} (approx.)` : type;
}

export function layoutModel(datasets: readonly AnyDataset[]): CanvasLayout {
  const names = datasets.map((dataset) => dataset.name as string);
  const found = joins(datasets);
  const column = columns(names, found);

  // Order each column by name, then once by the average row of its neighbours to cut crossings.
  const byColumn = new Map<number, string[]>();
  for (const name of [...names].sort()) {
    const index = column.get(name)!;
    byColumn.set(index, [...(byColumn.get(index) ?? []), name]);
  }
  const row = new Map<string, number>();
  for (const members of byColumn.values()) members.forEach((name, index) => row.set(name, index));
  for (const [index, members] of [...byColumn].sort(([a], [b]) => a - b)) {
    if (index === 0) continue;
    const weight = (name: string) => {
      const neighbours = found
        .filter((edge) => edge.to === name && column.get(edge.from)! < index)
        .map((edge) => row.get(edge.from)!);
      return neighbours.length
        ? neighbours.reduce((a, b) => a + b, 0) / neighbours.length
        : Infinity;
    };
    const ordered = [...members].sort((a, b) => weight(a) - weight(b) || a.localeCompare(b));
    byColumn.set(index, ordered);
    ordered.forEach((name, position) => row.set(name, position));
  }

  const lookup = new Map(datasets.map((dataset) => [dataset.name as string, dataset]));
  const fields = new Map(
    datasets.map((dataset) => {
      const rows: CanvasNode["fields"][number][] = dataset.dimensions.map((dimension) => ({
        name: dimension.name,
        type: dimension.type ?? "dimension",
        column: dimension.source?.kind === "column" ? dimension.source.column : null,
        kind: "dimension",
      }));
      for (const join of found) {
        const key =
          join.from === dataset.name ? join.fromKey : join.to === dataset.name ? join.toKey : null;
        if (key && !rows.some((row) => row.name === key || row.column === key)) {
          rows.push({ name: key, type: "join key", column: key, kind: "join" });
        }
        if (
          join.from === dataset.name &&
          join.to === dataset.name &&
          !rows.some((row) => row.name === join.toKey || row.column === join.toKey)
        ) {
          rows.push({ name: join.toKey, type: "join key", column: join.toKey, kind: "join" });
        }
      }
      rows.push(
        ...(dataset.measures as readonly AnyMeasure[]).map((measure) => ({
          name: measure.name,
          type: canvasMeasureType(measure),
          column: null,
          kind: "measure" as const,
        })),
      );
      return [dataset.name as string, rows] as const;
    }),
  );
  const heightOf = (name: string) =>
    Math.max(NODE_HEIGHT, FIELD_TOP + fields.get(name)!.length * FIELD_HEIGHT + 10);
  const columnHeight = (members: string[]) =>
    members.reduce((sum, name) => sum + heightOf(name), 0) +
    Math.max(0, members.length - 1) * ROW_GAP;
  const fullHeight = Math.max(0, ...[...byColumn.values()].map(columnHeight));

  const nodes: CanvasNode[] = [];
  for (const [index, members] of [...byColumn].sort(([a], [b]) => a - b)) {
    let y = PADDING + (fullHeight - columnHeight(members)) / 2;
    members.forEach((name) => {
      const dataset = lookup.get(name)!;
      nodes.push({
        name,
        source: sourceLabel(dataset.source),
        measures: dataset.measures.length,
        dimensions: dataset.dimensions.length,
        timeField: (dataset.timeField as string | undefined) ?? null,
        x: PADDING + index * (NODE_WIDTH + COLUMN_GAP),
        y,
        fields: fields.get(name)!,
        height: heightOf(name),
      });
      y += heightOf(name) + ROW_GAP;
    });
  }

  const node = new Map(nodes.map((item) => [item.name, item]));
  const edges: CanvasEdge[] = found.map((edge) => ({
    id: `${edge.from}.${edge.fromKey}->${edge.to}.${edge.toKey}`,
    from: edge.from,
    to: edge.to,
    cardinality: edge.cardinality,
    join: `${edge.from}.${edge.fromKey} = ${edge.to}.${edge.toKey}`,
    fromKey: edge.fromKey,
    toKey: edge.toKey,
    relationships: [...edge.relationships].sort(),
    ...edgeGeometry(node.get(edge.from)!, node.get(edge.to)!, edge.fromKey, edge.toKey),
  }));

  const columnCount = Math.max(0, ...byColumn.keys()) + 1;
  // Self-joins and same-column joins bow out past the right edge of their column.
  const bows = edges.some((edge) => node.get(edge.from)!.x === node.get(edge.to)!.x) ? 72 : 0;
  return {
    nodes,
    edges,
    width: PADDING * 2 + columnCount * NODE_WIDTH + (columnCount - 1) * COLUMN_GAP + bows,
    height: nodes.length ? PADDING * 2 + fullHeight : PADDING * 2,
  };
}
