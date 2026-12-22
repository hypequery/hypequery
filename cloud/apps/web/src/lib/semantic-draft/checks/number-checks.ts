import { createHash } from "node:crypto";
import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import { tenantScoped } from "@/lib/analyses/tenant-scoped";
import type { AnchorBinding } from "./anchor-search";
import { contractFingerprintJson, datasetAllowedFilters } from "@/lib/contracts";

/** How many numbers the optional pre-publish step offers. */
export const NUMBER_CHECK_LIMIT = 3;

export type NumberCheckTarget = {
  dataset: string;
  measure: string;
  label: string;
  timeField: string;
  /** The semantic filter that bounds `timeField`. */
  timeFilter: string;
  from: string;
  to: string;
  /** The period in words, e.g. "September 2026". */
  period: string;
};
export type NumberCheck = NumberCheckTarget & {
  verdict: "confirmed" | "wrong" | "skipped";
  /** What the model returned for the period, from the executor. */
  value: number | null;
  /** What the member says it should be. */
  expected?: number;
  /** Measured alternatives that land within 1% of the expected number. */
  explanations?: { changes: string[]; value: number }[];
  fingerprint: string;
  at: string;
};

type Dataset = ProtocolDeploymentContractAnyVersion["datasets"][number];

/**
 * Answers belong to the model they were given about; any model change makes
 * them stale. Version-neutral, so upgrading a draft to the contract 3 shape
 * isn't a change (`contractFingerprintJson`).
 */
const contractIdentity = (contract: ProtocolDeploymentContractAnyVersion) =>
  createHash("sha256").update(contractFingerprintJson(contract)).digest("hex");
export const numberCheckKey = (target: Pick<NumberCheckTarget, "dataset" | "measure">) =>
  `${target.dataset}.${target.measure}`;

/** The last full calendar month in UTC: a period people know the numbers for. */
export function lastFullMonth(now: Date) {
  const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  const to = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  return {
    from: from.toISOString(),
    to: to.toISOString(),
    period: from.toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" }),
  };
}

/** A timestamp the semantic API can bound with gte/lt, as the anchor search requires. */
function timeField(dataset: Dataset) {
  for (const dimension of dataset.dimensions) {
    if (dimension.type !== "timestamp" || !dimension.filterable) continue;
    const filter = datasetAllowedFilters(dataset).find(
      (item) =>
        String(item.field) === String(dimension.name) &&
        item.operators.includes("gte") &&
        item.operators.includes("lt"),
    );
    if (filter) return { field: String(dimension.name), filter: String(filter.name) };
  }
  return undefined;
}

const words = (text: string) =>
  new Set(
    (text.toLowerCase().match(/[a-z][a-z0-9]{1,}/g) ?? []).map((word) => word.replace(/s$/, "")),
  );

/**
 * Up to three measures to check, preferring ones the member named in their
 * opening answer, then one per dataset. Only exposed, untenanted datasets
 * with a bounded time field can be queried this way.
 */
export function numberCheckTargets(
  contract: ProtocolDeploymentContractAnyVersion,
  description: string,
  now: Date,
): NumberCheckTarget[] {
  const said = words(description);
  const month = lastFullMonth(now);
  const candidates = contract.datasets.flatMap((dataset, datasetIndex) => {
    const time = timeField(dataset);
    if (!time || !dataset.endpoint?.path || tenantScoped(contract, String(dataset.name))) return [];
    return dataset.measures.map((measure, measureIndex) => {
      const named = [measure.name, measure.label ?? "", ...(measure.synonyms ?? [])]
        .flatMap((text) => [...words(String(text).replace(/_/g, " "))])
        .some((word) => said.has(word));
      return {
        target: {
          dataset: String(dataset.name),
          measure: String(measure.name),
          label: String(measure.label ?? measure.name),
          timeField: time.field,
          timeFilter: time.filter,
          ...month,
        },
        named,
        order: datasetIndex * 1000 + measureIndex,
      };
    });
  });
  const chosen: NumberCheckTarget[] = [];
  const add = (target: NumberCheckTarget) => {
    if (
      chosen.length < NUMBER_CHECK_LIMIT &&
      !chosen.some((item) => numberCheckKey(item) === numberCheckKey(target))
    )
      chosen.push(target);
  };
  const ordered = [...candidates].sort((a, b) => a.order - b.order);
  // Measures the member named, then the first measure of each dataset, then the rest.
  ordered.filter((item) => item.named).forEach((item) => add(item.target));
  for (const item of ordered)
    if (!chosen.some((target) => target.dataset === item.target.dataset)) add(item.target);
  ordered.forEach((item) => add(item.target));
  return chosen;
}

/**
 * Ways the number could differ: each sampled value of a filterable string
 * dimension, other measures, other time fields. The anchor search tries them
 * one and two at a time when the member says the number is wrong.
 */
export function numberCheckAlternatives(
  contract: ProtocolDeploymentContractAnyVersion,
  schema: DiscoveredSchema,
  target: NumberCheckTarget,
): AnchorBinding["alternatives"] {
  const dataset = contract.datasets.find((item) => item.name === target.dataset);
  if (!dataset) return [];
  const table = schema.tables.find((item) => item.name === dataset.source);
  const filters = datasetAllowedFilters(dataset).flatMap((filter) => {
    if (!filter.operators.includes("eq")) return [];
    const dimension = dataset.dimensions.find((item) => String(item.name) === String(filter.field));
    if (!dimension || dimension.type !== "string" || dimension.source.kind !== "column") return [];
    const column = dimension.source.column;
    const samples = table?.columns.find((item) => item.name === column)?.stats?.samples ?? [];
    return samples.slice(0, 3).map((value) => ({
      kind: "filter" as const,
      field: String(filter.name),
      value,
    }));
  });
  const measures = dataset.measures
    .filter((measure) => measure.name !== target.measure)
    .slice(0, 2)
    .map((measure) => ({ kind: "measure" as const, measure: String(measure.name) }));
  const times = dataset.dimensions
    .filter((dimension) => dimension.type === "timestamp" && dimension.name !== target.timeField)
    .filter((dimension) =>
      datasetAllowedFilters(dataset).some(
        (filter) =>
          String(filter.field) === String(dimension.name) &&
          filter.operators.includes("gte") &&
          filter.operators.includes("lt"),
      ),
    )
    .slice(0, 1)
    .map((dimension) => ({ kind: "time" as const, timeField: String(dimension.name) }));
  return [...filters.slice(0, 5), ...measures, ...times].slice(0, 8);
}

export function numberCheckFingerprint(contract: ProtocolDeploymentContractAnyVersion) {
  return contractIdentity(contract);
}

/** Replaces the earlier answer for the same measure. */
export function withNumberCheck(schema: DiscoveredSchema, check: NumberCheck): DiscoveredSchema {
  return {
    ...schema,
    numberChecks: [
      ...(schema.numberChecks ?? []).filter(
        (item) => numberCheckKey(item) !== numberCheckKey(check),
      ),
      check,
    ],
  };
}
