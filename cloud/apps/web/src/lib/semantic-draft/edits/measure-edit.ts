import {
  DEFAULT_PROTOCOL_DEPLOYMENT_LIMITS,
  type ProtocolDeploymentContractAnyVersion,
} from "@hypequery/protocol";
import { z } from "zod";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import { compileDerivedFormula } from "../contract/derived-formula";
import { staticGates, type GateIssue } from "../checks/gates";
import {
  EDITABLE_MEASURE_TYPES,
  levelText,
  measureEditOf,
  percentileLevelOf,
  type MeasureEdit,
} from "../contract/measure-input";
import { applyFilterEdits, filterEditSchema } from "./filter-edit";
import type { FilterEdit } from "../contract/filter-input";
import { accessEditSchema, applyAccessEdit } from "./access-edit";
import { applyDimensionEdits, dimensionEditSchema } from "./dimension-edit";
import type { DimensionEdit } from "../contract/dimension-input";
import type { AccessEdit } from "../contract/access-input";
import { editText as text, matchOriginals, withCopy } from "./item-edits";
import {
  isBaseMeasure,
  isDerivedMeasure,
  measureInputs,
  prepareDraftContract,
} from "@/lib/contracts";
export const measureEditRequestSchema = z
  .object({
    dataset: text,
    expectedRevision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    access: accessEditSchema.optional(),
    filters: z
      .array(filterEditSchema)
      .max(DEFAULT_PROTOCOL_DEPLOYMENT_LIMITS.maxDatasetItems)
      .optional(),
    dimensions: z
      .array(dimensionEditSchema)
      .max(DEFAULT_PROTOCOL_DEPLOYMENT_LIMITS.maxDatasetItems)
      .optional(),
    measures: z
      .array(
        z
          .object({
            originalName: text.optional(),
            name: text,
            type: text,
            field: text,
            formula: text,
            label: text,
            description: text,
            format: text,
            currency: text,
            argField: text.optional(),
            level: text.optional(),
          })
          .strict(),
      )
      .max(DEFAULT_PROTOCOL_DEPLOYMENT_LIMITS.maxDatasetItems),
    /**
     * A proposal the assistant staged, to edit before it is applied; the
     * draft's own contract otherwise. Only previewed here: applying it goes
     * through the same checks as any edit.
     */
    against: z
      .object({ datasets: z.array(z.unknown()) })
      .passthrough()
      .optional(),
  })
  .strict();

/** What defines a measure of any kind, dropped when an edit gives it another definition. */
const DEFINITION_KEYS = [
  "kind",
  "aggregation",
  "field",
  "filters",
  "uses",
  "expression",
  "sql",
  "argField",
  "level",
  "stateFunction",
  "measure",
  "requiresTimeRange",
  "trailing",
  "toDate",
  "cumulative",
  "interval",
  "grain",
  "timeGrain",
  "fillTimeGrain",
  "then",
  "keep",
  "exclude",
  "removeFilters",
  "approximate",
] as const;

export type MeasureReferences = {
  readonly columns: readonly string[];
  readonly measures: readonly string[];
};

/** No SQL is executed. Core's published parser produces the portable expression. */
export function validateMeasureEdits(
  contract: ProtocolDeploymentContractAnyVersion,
  schema: DiscoveredSchema,
  datasetName: string,
  edits: readonly MeasureEdit[],
  access?: AccessEdit,
  dimensionEdits?: readonly DimensionEdit[],
  filterEdits?: readonly FilterEdit[],
) {
  const index = contract.datasets.findIndex((dataset) => dataset.name === datasetName);
  const filterResult =
    contract.datasets[index] && filterEdits
      ? applyFilterEdits(contract, index, filterEdits)
      : undefined;
  const dimensionBase = filterResult
    ? ({
        ...contract,
        datasets: contract.datasets.map((item, i) => (i === index ? filterResult.dataset : item)),
      } as ProtocolDeploymentContractAnyVersion)
    : contract;
  const dimensionResult =
    contract.datasets[index] && dimensionEdits
      ? applyDimensionEdits(dimensionBase, index, dimensionEdits)
      : undefined;
  const originalDataset =
    dimensionResult?.dataset ?? filterResult?.dataset ?? contract.datasets[index];
  const accessResult =
    originalDataset && access
      ? applyAccessEdit(originalDataset, access, `$.datasets[${index}]`)
      : undefined;
  const dataset = accessResult?.dataset ?? originalDataset;
  const references: MeasureReferences[] = [];
  const issues: GateIssue[] = [
    ...(filterResult?.issues ?? []),
    ...(dimensionResult?.issues ?? []),
    ...(accessResult?.issues ?? []),
  ];
  if (!dataset)
    return {
      ok: false as const,
      issues: [{ path: "$.datasets", message: "Dataset not found in this draft." }],
      references,
    };
  const originals = new Map(dataset.measures.map((measure) => [measure.name as string, measure]));
  const originalOf = matchOriginals(originals, "measure", issues);
  const measures = edits.map((edit, i) => {
    const at = `$.datasets[${index}].measures[${i}]`;
    const original = originalOf(edit.originalName, at);
    const originalType = original && measureEditOf(original).type;
    if (
      !(EDITABLE_MEASURE_TYPES as readonly string[]).includes(edit.type) &&
      edit.type !== originalType
    )
      issues.push({
        path: `${at}.aggregation`,
        message: "Choose one of the supported measure types.",
      });
    const common = withCopy<
      Record<string, unknown>,
      "label" | "description" | "format" | "currency"
    >({ ...original, name: edit.name }, edit, ["label", "description", "format", "currency"]);
    // A window, shift, nested or total measure keeps its definition; only its copy is edited here.
    if (
      original &&
      !isBaseMeasure(original) &&
      !isDerivedMeasure(original) &&
      edit.type === original.kind
    ) {
      references.push({ columns: [], measures: measureInputs(original) });
      return common;
    }
    if (edit.type === "derived") {
      if (
        original &&
        isDerivedMeasure(original) &&
        edit.formula === measureEditOf(original).formula
      ) {
        references.push({ columns: [], measures: original.uses.map((use) => use.measure) });
        return common;
      }
      const compiled = compileDerivedFormula(edit.formula);
      if (!compiled.ok) {
        for (const message of compiled.issues) issues.push({ path: `${at}.expression`, message });
        references.push({ columns: [], measures: [] });
        return common;
      }
      references.push({ columns: [], measures: compiled.uses.map((use) => use.measure) });
      for (const key of DEFINITION_KEYS) delete common[key];
      return { ...common, kind: "derived", expression: compiled.expression, uses: compiled.uses };
    }
    const selectionColumn = edit.type === "argMax" || edit.type === "argMin";
    const originalBase = original && isBaseMeasure(original) ? original : undefined;
    const argField = edit.argField ?? originalBase?.argField ?? "";
    references.push({
      columns: [...new Set([edit.field, ...(selectionColumn ? [argField] : [])].filter(Boolean))],
      measures: [],
    });
    if (edit.type !== originalType) for (const key of DEFINITION_KEYS) delete common[key];
    if (selectionColumn) common.argField = argField;
    else delete common.argField;
    if (edit.type === "percentile") {
      const level = percentileLevelOf(edit.level ?? levelText(originalBase?.level));
      if (level === null)
        issues.push({
          path: `${at}.level`,
          message: "Choose a percentile level from 0 to 1 (0.5 is the median).",
        });
      common.level = level ?? NaN;
    } else delete common.level;
    return {
      ...common,
      aggregation: edit.type,
      field: edit.field,
      filters: originalBase?.filters ?? [],
    };
  });
  const names = new Set(edits.map((edit) => edit.name));
  references.forEach((reference, i) => {
    for (const name of reference.measures)
      if (!names.has(name))
        issues.push({
          path: `$.datasets[${index}].measures[${i}].uses`,
          message: `"${name}" is used by "${edits[i]!.name}". Keep it or update that formula before deleting or renaming it.`,
        });
  });
  if (issues.length) return { ok: false as const, issues, references };
  const candidate = {
    ...contract,
    datasets: contract.datasets.map((item, i) => (i === index ? { ...dataset, measures } : item)),
  };
  const gates = staticGates(candidate, schema);
  if (!gates.slice(0, 2).every((gate) => gate.ok))
    return {
      ok: false as const,
      issues: gates.slice(0, 2).flatMap((gate) => gate.issues),
      references,
      gates,
    };
  return {
    ok: true as const,
    contract: prepareDraftContract(candidate),
    gates,
    references,
    issues,
  };
}
