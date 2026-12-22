import { z } from "zod";
import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import {
  tileFilterSchema,
  type TileFilter,
} from "@hypequery/embed/internal/dashboard-lib/document";
import { isBaseMeasure, type AnyMeasure } from "@/lib/contracts";

/**
 * "Save as a measure" (decision 0032 §5): a number a member built on a
 * tile, written into a draft as the measure it stands for. A measure's own
 * filter becomes a copy of that measure with the filter's conditions; a formula
 * becomes a derived measure. Either goes in as the assistant's `upsert_measure`
 * would write it, so the same checks apply.
 */

const identifier = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/);

/** A formula as a tile holds it (Core's query `formula`), checked as it is translated. */
type FormulaNode = { readonly op: string; readonly args: readonly unknown[] };

export const saveAsMeasureSchema = z
  .object({
    dataset: identifier,
    name: identifier,
    label: z.string().trim().min(1).max(200),
    /** What it is, in words: the tile's own reading of it ("Revenue (plan is “pro”)"). */
    description: z.string().trim().min(1).max(1_000),
    from: z.discriminatedUnion("kind", [
      z
        .object({
          kind: z.literal("filter"),
          measure: identifier,
          where: z.array(tileFilterSchema).min(1).max(20),
        })
        .strict(),
      z
        .object({
          kind: z.literal("formula"),
          formula: z.object({ op: z.string(), args: z.array(z.unknown()).max(8) }).strict(),
        })
        .strict(),
    ]),
  })
  .strict();

export type SaveAsMeasure = z.infer<typeof saveAsMeasureSchema>;

/** One fixed filter as `upsert_measure` takes it; its own schema checks it when applied. */
type MeasureFilterInput = { field: string; operator: string; value?: unknown };

/** The `upsert_measure` call, checked by the tool's own input schema when applied. */
export type UpsertMeasureCall = {
  readonly dataset: string;
  readonly name: string;
  readonly [key: string]: unknown;
};

const BINARY: Readonly<Record<string, string>> = {
  add: "+",
  subtract: "-",
  multiply: "*",
  divide: "/",
};
const CALLS = new Set(["coalesce", "round", "floor", "ceil"]);

const isArray = (value: unknown): value is { $hypequery: { values: unknown[] } } =>
  typeof value === "object" &&
  value !== null &&
  "$hypequery" in value &&
  Array.isArray((value as { $hypequery: { values?: unknown } }).$hypequery.values);

/** A tile condition or a measure's stored filter as `upsert_measure` takes one; a string says why not. */
function filterInput(filter: TileFilter | unknown): MeasureFilterInput | string {
  const parsed = tileFilterSchema.safeParse(filter);
  if (!parsed.success) return "Only plain conditions can be saved with a measure.";
  const { operator, left } = parsed.data;
  if (left.name.includes("."))
    return "A condition on a related dataset's field can't be saved with a measure.";
  if (!("right" in parsed.data)) return { field: left.name, operator };
  const value = parsed.data.right.value;
  return {
    field: left.name,
    operator,
    value: isArray(value) ? value.$hypequery.values : value,
  };
}

/** A query formula as a derived measure's text, over the dataset's own measures. */
function formulaText(node: unknown, measures: ReadonlySet<string>): string {
  if (typeof node === "number" && Number.isFinite(node)) return String(node);
  if (typeof node === "string") {
    if (!measures.has(node))
      throw new Error(`Save "${node}" as a measure first: a formula reads measures.`);
    return node;
  }
  if (typeof node !== "object" || node === null) throw new Error("The formula can't be read.");
  const { op, args } = node as FormulaNode;
  if (typeof op !== "string" || !Array.isArray(args)) throw new Error("The formula can't be read.");
  const parts = args.map((arg) => formulaText(arg, measures));
  if (Object.hasOwn(BINARY, op) && parts.length === 2) {
    // A measure divides by a value of zero as no value, not infinity.
    const right =
      op === "divide" && typeof args[1] !== "number" ? `nullifzero(${parts[1]})` : parts[1];
    return `(${parts[0]} ${BINARY[op]} ${right})`;
  }
  if (op === "percentChange" && parts.length === 2)
    return `((${parts[0]} - ${parts[1]}) / nullifzero(${parts[1]}))`;
  if (op === "nullIfZero" && parts.length === 1) return `nullifzero(${parts[0]})`;
  if (CALLS.has(op)) return `${op}(${parts.join(", ")})`;
  throw new Error(`A formula with ${op} can't be saved as a measure.`);
}

const unwrap = (text: string) =>
  text.startsWith("(") && text.endsWith(")") ? text.slice(1, -1) : text;

/**
 * The `upsert_measure` call that saves this number into the draft, or why it
 * can't be: the dataset, a name the dataset already uses, a measure that
 * isn't the dataset's own, or a condition a measure can't hold.
 */
export function saveAsMeasureInput(
  contract: ProtocolDeploymentContractAnyVersion,
  request: SaveAsMeasure,
): UpsertMeasureCall | string {
  const dataset = contract.datasets.find((item) => item.name === request.dataset);
  if (!dataset) return `This draft has no dataset "${request.dataset}".`;
  const measures = dataset.measures as readonly AnyMeasure[];
  const taken = [...measures, ...dataset.dimensions].some((item) => item.name === request.name);
  if (taken)
    return `"${request.dataset}" already has a field named "${request.name}". Choose another name.`;
  const copy = {
    dataset: dataset.name,
    name: request.name,
    label: request.label,
    description: request.description,
    synonyms: [],
  };

  if (request.from.kind === "formula") {
    try {
      const formula = unwrap(
        formulaText(request.from.formula, new Set(measures.map((measure) => measure.name))),
      );
      return { ...copy, aggregation: "derived", formula };
    } catch (error) {
      return error instanceof Error ? error.message : "The formula can't be read.";
    }
  }

  const { measure: name, where } = request.from;
  const base = measures.find((measure) => measure.name === name);
  if (!base) return `This draft's "${dataset.name}" has no measure "${name}".`;
  if (!isBaseMeasure(base))
    return `"${name}" is worked out from other measures, so it can't take conditions of its own.`;
  const filters: MeasureFilterInput[] = [];
  for (const filter of [...(base.filters ?? []), ...where]) {
    const input = filterInput(filter);
    if (typeof input === "string") return input;
    filters.push(input);
  }
  return {
    ...copy,
    aggregation: base.aggregation,
    column: base.field,
    ...(base.argField ? { arg_column: base.argField } : {}),
    ...(base.level !== undefined ? { level: base.level } : {}),
    filters,
    ...(base.format ? { format: base.format } : {}),
    ...(base.unit ? { unit: base.unit } : {}),
    ...(base.currency ? { currency: base.currency } : {}),
  };
}
