import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import { resolveFieldColumn } from "@hypequery/onboard-engine/introspection";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import { mergeableStateOf, simpleAggregateOf } from "@hypequery/onboard-engine/field-type";
import { MEASURE_FINDING_KINDS } from "@hypequery/onboard-engine/measure-finding-types";
import {
  kindOfIssue,
  onboardingIssues,
  type OnboardingResolution,
} from "@/lib/semantic-draft/issues/issues";
import { notIncludedReason } from "@/lib/semantic-draft/issues/not-included-reasons";
import { tableBlocker } from "@/lib/semantic-draft/issues/table-blockers";
import type { GateIssue } from "./gate-types";
import { isBaseMeasure, isDerivedMeasure } from "@/lib/contracts";

type DraftDataset = ProtocolDeploymentContractAnyVersion["datasets"][number];
type DraftMeasure = DraftDataset["measures"][number];

/** Raw row totals: what versioned rows and repeated keys distort. */
const ROW_TOTALS = new Set(["sum", "count", "avg"]);
function usesRowTotals(
  dataset: DraftDataset,
  measure: DraftMeasure,
  seen = new Set<string>(),
): boolean {
  if (seen.has(measure.name)) return true;
  if (isBaseMeasure(measure)) return ROW_TOTALS.has(measure.aggregation);
  const next = new Set([...seen, measure.name]);
  const uses = isDerivedMeasure(measure)
    ? measure.uses.map((use) => use.measure)
    : [measure.measure];
  return uses.some((use) => {
    const dependency = dataset.measures.find((candidate) => candidate.name === use);
    return dependency === undefined || usesRowTotals(dataset, dependency, next);
  });
}

/**
 * Versioned rows and repeated keys distort row totals, so they hold sum/count/avg and their
 * dependents; e.g. countDistinct of the record key stays publishable. Status and
 * aggregate-state findings affect every measure over the table.
 */
function holdsMeasure(
  kind: string,
  dataset: DraftDataset,
  measure: DraftMeasure,
  schema?: DiscoveredSchema,
) {
  // Measure findings are questions whose answer changes the draft; they never hold a measure.
  if (MEASURE_FINDING_KINDS.has(kind)) return false;
  // A dataset read as current rows no longer counts old versions or repeats.
  if (kind === "versioned" || kind === "grain")
    return !dataset.rowResolution && usesRowTotals(dataset, measure);
  if (kind === "aggregate-state" && schema && !("kind" in measure) && measure.field) {
    const column = resolveFieldColumn(dataset, measure.field);
    const type = schema.tables
      .find((table) => table.name === dataset.source)
      ?.columns.find((item) => item.name === column)?.type;
    // Re-applying a SimpleAggregateFunction's own function over unmerged rows is the merged result.
    if (simpleAggregateOf(type ?? "")?.fn === measure.aggregation) return false;
    // A merge measure finalizes the stored states of its own function.
    if (measure.aggregation === "merge" && mergeableStateOf(type ?? "") === measure.stateFunction)
      return false;
  }
  return true;
}

/** Holds follow source tables and new measures; corrected statuses require executable filter proof. */
export function heldMeasureIssues(
  contract: ProtocolDeploymentContractAnyVersion,
  resolutions: readonly OnboardingResolution[] = [],
  schema?: DiscoveredSchema,
): GateIssue[] {
  const latest = new Map(resolutions.map((resolution) => [resolution.issueId, resolution]));
  const unanswered = schema
    ? onboardingIssues(schema, contract, resolutions).filter((issue) => !issue.resolution)
    : [];
  return contract.datasets.flatMap((dataset, datasetIndex) =>
    dataset.measures.flatMap((measure, index) => {
      const blocking = [...latest.values()].find(
        (resolution) =>
          resolution.table === dataset.source &&
          // Status answers are kept as context for the assistant; they never hold a measure.
          kindOfIssue(resolution.issueId) !== "statuses" &&
          resolution.hold &&
          holdsMeasure(kindOfIssue(resolution.issueId), dataset, measure, schema),
      );
      const pending = unanswered.find(
        (issue) =>
          issue.table === dataset.source && holdsMeasure(issue.kind, dataset, measure, schema),
      );
      const kind = blocking ? kindOfIssue(blocking.issueId) : pending?.kind;
      if (!kind) return [];
      const table = schema?.tables.find((item) => item.name === dataset.source);
      // Mergeable states aren't an app limitation: the measure should merge them.
      if (kind === "aggregate-state" && table && !tableBlocker(table))
        return [
          {
            path: `$.datasets[${datasetIndex}].measures[${index}]`,
            message: `${dataset.name}.${measure.name} reads stored aggregate states in ${dataset.source}; make it a merge measure over the state column instead.`,
          },
        ];
      const reason = notIncludedReason(kind);
      return [
        {
          path: `$.datasets[${datasetIndex}].measures[${index}]`,
          message: reason
            ? `${dataset.name}.${measure.name} isn't included yet: ${dataset.source} ${reason}.`
            : `${dataset.name}.${measure.name} waits on an open question about ${dataset.source}.`,
        },
      ];
    }),
  );
}
