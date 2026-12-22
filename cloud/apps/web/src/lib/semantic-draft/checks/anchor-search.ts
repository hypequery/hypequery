import { sortKeysDeep } from "@/lib/canonical-json";
import { withEndpointPaths } from "@hypequery/onboard-engine/endpoint-paths";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import type { RunQuery, AnswerQuery } from "@/lib/analyses/run-query";
import type { SetupAnswers } from "../setup/setup-answers";
import { tenantScoped } from "@/lib/analyses/tenant-scoped";
import { datasetAllowedFilters, prepareAuthoredContract } from "@/lib/contracts";

const name = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/);
const instant = z
  .string()
  .datetime({ offset: true })
  .refine(
    (value) => (value.match(/\.(\d+)/)?.[1]?.length ?? 0) <= 9,
    "Timestamp bounds support at most nine fractional digits.",
  );
// Compare UTC seconds and the original fraction, without Date's millisecond rounding.
function instantKey(value: string) {
  const fraction = value.match(/\.(\d+)/)?.[1] ?? "";
  const seconds = value.replace(/\.\d+/, "");
  const parsed = new Date(seconds);
  if (!Number.isFinite(parsed.getTime())) return "";
  return parsed.toISOString().slice(0, 19) + "." + fraction.padEnd(9, "0");
}
export const anchorBindingSchema = z
  .object({
    dataset: name,
    measure: name,
    timeField: name,
    sourceTable: z.string().min(1).max(200),
    from: instant,
    to: instant,
    tolerancePct: z.number().finite().min(0).max(20).default(1),
    alternatives: z
      .array(
        z.discriminatedUnion("kind", [
          z
            .object({
              kind: z.literal("filter"),
              field: name,
              value: z.union([z.string().max(200), z.number().finite(), z.boolean()]),
            })
            .strict(),
          z.object({ kind: z.literal("measure"), measure: name }).strict(),
          z.object({ kind: z.literal("time"), timeField: name }).strict(),
        ]),
      )
      .max(8)
      .default([]),
  })
  .strict()
  .refine(
    (binding) =>
      Boolean(instantKey(binding.from)) && instantKey(binding.from) < instantKey(binding.to),
    "The period end must follow its start.",
  );
export type AnchorBinding = z.infer<typeof anchorBindingSchema>;
export type AnchorResult = {
  changes: string[];
  query: AnswerQuery;
  status: "measured" | "skipped";
  value?: number;
  delta?: number;
  withinTolerance?: boolean;
  reason?: string;
  at: string;
};
export type AnchorSearchReport = {
  anchor: SetupAnswers["anchor"];
  binding: AnchorBinding;
  fingerprint: string;
  releaseIdentity: string;
  baseline: AnchorResult;
  variants: AnchorResult[];
  outcome: "matched" | "mismatch" | "skipped";
  truncated: boolean;
  at: string;
};
/** A plain decimal number as text, optionally signed or in e-notation: no hex, Infinity or spaces. */
const isDecimalText = (text: string) => /^-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text);
export const ANCHOR_LIMITS = { variants: 40, deadlineMs: 30_000, queryMs: 5_000 } as const;
export const anchorFingerprint = (
  contract: ProtocolDeploymentContractAnyVersion,
  anchor: SetupAnswers["anchor"],
  schema?: DiscoveredSchema,
) =>
  createHash("sha256")
    .update(
      JSON.stringify(
        sortKeysDeep([
          prepareAuthoredContract(withEndpointPaths(contract)).identity,
          anchor,
          schema?.database,
          schema?.tables,
        ]),
      ),
    )
    .digest("hex");
function comparison(
  field: string,
  operator: "gte" | "lt" | "eq",
  value: string | number | boolean,
) {
  return {
    kind: "comparison" as const,
    operator,
    left: { kind: "reference" as const, name: field },
    right: { kind: "literal" as const, value },
  };
}
/** Explicit semantic bindings only: never infer dates, parse dashboard labels, or change a definition. */
export function anchorQueries(
  contract: ProtocolDeploymentContractAnyVersion,
  anchor: SetupAnswers["anchor"],
  raw: unknown,
) {
  const binding = anchorBindingSchema.parse(raw);
  if (
    !anchor.metric.trim() ||
    !anchor.period.trim() ||
    !anchor.source.trim() ||
    !isDecimalText(anchor.value.trim()) ||
    !Number.isFinite(Number(anchor.value))
  )
    throw new Error("Save an anchor with a metric, numeric value, period and source first.");
  const dataset = contract.datasets.find((item) => item.name === binding.dataset);
  if (
    !dataset ||
    dataset.source !== binding.sourceTable ||
    !dataset.endpoint?.path ||
    tenantScoped(contract, binding.dataset)
  )
    throw new Error("Bind an exposed, non-tenant dataset and its exact source table.");
  const requireMeasure = (measure: string) => {
    if (!dataset.measures.some((item) => item.name === measure))
      throw new Error("Choose an existing semantic measure.");
  };
  const requireTime = (field: string) => {
    const dimension = dataset.dimensions.find(
      (item) => item.name === field && item.type === "timestamp" && item.filterable,
    );
    const filter = datasetAllowedFilters(dataset).find(
      (item) =>
        item.field === field && item.operators.includes("gte") && item.operators.includes("lt"),
    );
    if (!dimension || !filter)
      throw new Error("Choose an existing timestamp with declared gte/lt semantic filters.");
    return String(filter.name);
  };
  requireMeasure(binding.measure);
  requireTime(binding.timeField);
  for (const alternative of binding.alternatives) {
    if (alternative.kind === "measure") requireMeasure(alternative.measure);
    else if (alternative.kind === "time") requireTime(alternative.timeField);
    else if (
      !datasetAllowedFilters(dataset).some(
        (item) => item.name === alternative.field && item.operators.includes("eq"),
      )
    )
      throw new Error("Alternatives must use existing filterable dimensions.");
  }
  const build = (changes: AnchorBinding["alternatives"]): AnswerQuery => {
    const measure = changes.find((item) => item.kind === "measure");
    const time = changes.find((item) => item.kind === "time");
    return {
      measures: [measure?.kind === "measure" ? measure.measure : binding.measure],
      filters: [
        comparison(
          requireTime(time?.kind === "time" ? time.timeField : binding.timeField),
          "gte",
          binding.from,
        ),
        comparison(
          requireTime(time?.kind === "time" ? time.timeField : binding.timeField),
          "lt",
          binding.to,
        ),
        ...changes.flatMap((item) =>
          item.kind === "filter" ? [comparison(item.field, "eq", item.value)] : [],
        ),
      ],
      limit: 1,
    };
  };
  const label = (item: AnchorBinding["alternatives"][number]) =>
    item.kind === "measure"
      ? `Measure: ${item.measure}`
      : item.kind === "time"
        ? `Time field: ${item.timeField}`
        : `${item.field} = ${JSON.stringify(item.value)}`;
  const variants: { changes: string[]; query: AnswerQuery }[] = [];
  const seen = new Set([JSON.stringify(build([]))]);
  const add = (items: AnchorBinding["alternatives"]) => {
    if (
      items.length === 2 &&
      items[0]!.kind === items[1]!.kind &&
      (items[0]!.kind !== "filter" ||
        (items[1]!.kind === "filter" && items[0]!.field === items[1]!.field))
    )
      return;
    const query = build(items),
      key = JSON.stringify(query);
    if (!seen.has(key)) {
      seen.add(key);
      variants.push({ changes: items.map(label), query });
    }
  };
  binding.alternatives.forEach((item) => add([item]));
  for (let i = 0; i < binding.alternatives.length; i++)
    for (let j = i + 1; j < binding.alternatives.length; j++)
      add([binding.alternatives[i]!, binding.alternatives[j]!]);
  return {
    binding,
    baseline: build([]),
    variants: variants.slice(0, ANCHOR_LIMITS.variants),
    omitted: variants.length > ANCHOR_LIMITS.variants,
  };
}

/** Every value and delta comes from the executor; missing/non-scalar results cannot match zero. */
export async function searchAnchor(input: {
  contract: ProtocolDeploymentContractAnyVersion;
  anchor: SetupAnswers["anchor"];
  binding: unknown;
  releaseIdentity: string;
  runQuery: RunQuery;
  schema?: DiscoveredSchema;
  now?: () => number;
}): Promise<AnchorSearchReport> {
  const planned = anchorQueries(input.contract, input.anchor, input.binding);
  const now = input.now ?? Date.now,
    deadline = now() + ANCHOR_LIMITS.deadlineMs;
  const expected = Number(input.anchor.value);
  const run = async (query: AnswerQuery, changes: string[]): Promise<AnchorResult> => {
    const at = new Date(now()).toISOString();
    const skipped = (reason: string): AnchorResult => ({
      changes,
      query,
      status: "skipped",
      reason,
      at,
    });
    if (now() >= deadline) return skipped("Run deadline reached.");
    try {
      const result = await input.runQuery(planned.binding.dataset, query);
      if (!result.ok) return skipped(`Semantic query refused (${result.status}).`);
      const raw = result.rows.length === 1 ? result.rows[0]?.[query.measures![0]!] : undefined;
      const numeric = typeof raw === "number" || (typeof raw === "string" && isDecimalText(raw));
      if (!numeric || !Number.isFinite(Number(raw)))
        return skipped("The semantic result was not one finite aggregate value.");
      const value = Number(raw),
        delta = value - expected;
      if (!Number.isFinite(delta)) return skipped("The measured delta exceeded the numeric range.");
      return {
        changes,
        query,
        status: "measured",
        value,
        delta,
        withinTolerance:
          Math.abs(delta) <= (Math.abs(expected) * planned.binding.tolerancePct) / 100,
        at,
      };
    } catch {
      return skipped("Semantic query failed or exceeded its deadline.");
    }
  };
  const baseline = await run(planned.baseline, []),
    variants: AnchorResult[] = [];
  if (baseline.status === "measured" && !baseline.withinTolerance)
    for (const variant of planned.variants)
      variants.push(await run(variant.query, variant.changes));
  return {
    anchor: input.anchor,
    binding: planned.binding,
    fingerprint: anchorFingerprint(input.contract, input.anchor, input.schema),
    releaseIdentity: input.releaseIdentity,
    baseline,
    variants,
    outcome:
      baseline.status !== "measured"
        ? "skipped"
        : baseline.withinTolerance
          ? "matched"
          : "mismatch",
    truncated:
      planned.omitted || variants.some((variant) => variant.reason === "Run deadline reached."),
    at: new Date(now()).toISOString(),
  };
}
