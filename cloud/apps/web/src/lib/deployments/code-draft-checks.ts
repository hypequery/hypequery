import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import {
  measureCheckFingerprint,
  type MeasureCheck,
} from "@hypequery/onboard-engine/measure-check-types";
import { withGrainFindings } from "@hypequery/onboard-engine/grain-checks";
import { heldMeasureIssues } from "@/lib/semantic-draft/checks/held-measure-issues";
import { failedCheckReason } from "@/lib/semantic-draft/ledger/measure-confidence-ledger";
import { issueTarget } from "@/lib/semantic-draft/checks/issue-path";
import { tableSourceOf } from "@hypequery/onboard-engine/table-source";
import type { CodeDraftCheckItem, CodeDraftCheckReport } from "./code-draft-check-report";

export type { CodeDraftCheckItem, CodeDraftCheckReport } from "./code-draft-check-report";

/**
 * The app's number checks (M1, M2, J1, S1 and the grain checks) on a
 * code-authored draft release, the same checks an app draft runs during
 * setup. Pure: the runner below takes its ClickHouse access as functions.
 *
 * As on the app's drafts, a failed check holds the measure and nothing a member
 * confirms clears it (0014): a code draft with a failure can't be
 * promoted until the code is fixed and deployed to the draft again. A release
 * is immutable, so there is no "publish what's ready" subset for code. Checks
 * the app could not run are listed but don't block, because a code draft has no
 * per-measure confirmation step; whoever controls the repository owns them.
 */

type Dataset = ProtocolDeploymentContractAnyVersion["datasets"][number];
const isDerived = (measure: Dataset["measures"][number]) => "kind" in measure;
const keyOf = (item: { dataset: string; measure: string }) => `${item.dataset}.${item.measure}`;

/** Failures and unverified checks from a schema carrying this release's check results. */
export function summarizeCodeDraftChecks(
  contract: ProtocolDeploymentContractAnyVersion,
  schema: DiscoveredSchema,
  releaseIdentity: string,
  checkedAt: string,
): CodeDraftCheckReport {
  const fingerprint = measureCheckFingerprint(contract, schema);
  const cells = (schema.measureChecks ?? []).filter(
    (cell) => cell.applicable !== false && cell.fingerprint === fingerprint,
  );
  const failures = new Map<string, CodeDraftCheckItem>();
  const unverified = new Map<string, CodeDraftCheckItem>();
  const add = (map: Map<string, CodeDraftCheckItem>, item: CodeDraftCheckItem) =>
    map.set(`${keyOf(item)}\n${item.check}\n${item.relationship ?? ""}`, item);

  for (const cell of cells) {
    const item = {
      dataset: cell.dataset,
      measure: cell.measure,
      check: cell.check,
      ...(cell.relationship ? { relationship: cell.relationship } : {}),
    };
    if (cell.outcome === "failed")
      add(failures, { ...item, reason: failedCheckReason(cell.check, cell.relationship) });
    else if (cell.outcome === "skipped") add(unverified, { ...item, reason: cell.reason });
  }

  // Grain findings hold the same measures they hold on an app draft: row totals
  // (sum, count, avg and their dependents) over a dataset that reads raw rows.
  const grain = (schema.grainChecks ?? []).filter((check) => check.applicable !== false);
  const found = grain.filter((check) => check.status === "finding");
  if (found.length) {
    // Only measured findings: a grain check that couldn't run is listed, not held.
    const held = heldMeasureIssues(
      contract,
      [],
      withGrainFindings({ ...schema, analysis: undefined }, found),
    );
    for (const issue of held) {
      const target = issueTarget(contract, issue.path);
      const dataset = target.dataset;
      const measure = target.exact ? target.measure : undefined;
      const check = dataset && found.find((item) => item.table === dataset.source);
      if (dataset && measure && check)
        add(failures, {
          dataset: dataset.name,
          measure: measure.name,
          check: check.id,
          reason: `${check.summary} Read ${check.table} as current rows, or count something these repeats can't change.`,
        });
    }
  }
  for (const check of grain.filter((item) => item.status === "skipped"))
    for (const dataset of contract.datasets.filter((item) => item.source === check.table))
      for (const measure of dataset.measures)
        add(unverified, {
          dataset: dataset.name,
          measure: measure.name,
          check: check.id,
          reason: check.reason ?? check.summary,
        });

  // A derived, window or shift measure is no surer than the measures it reads:
  // a derived one its `uses`, a window or shift its base `measure` (contract 3).
  const inputsOf = (measure: Dataset["measures"][number]): readonly string[] =>
    !isDerived(measure)
      ? []
      : "uses" in measure
        ? measure.uses.map((use) => String(use.measure))
        : "measure" in measure
          ? [String(measure.measure)]
          : [];
  for (let changed = true; changed;) {
    changed = false;
    for (const dataset of contract.datasets)
      for (const measure of dataset.measures) {
        const inputs = inputsOf(measure);
        if (!inputs.length) continue;
        const own = keyOf({ dataset: dataset.name, measure: measure.name });
        if ([...failures.values()].some((item) => keyOf(item) === own)) continue;
        const failing = inputs.find((input) =>
          [...failures.values()].some(
            (item) => item.dataset === dataset.name && item.measure === input,
          ),
        );
        if (!failing) continue;
        add(failures, {
          dataset: dataset.name,
          measure: measure.name,
          check: "uses",
          reason: `Uses ${failing}, which fails a number check.`,
        });
        changed = true;
      }
  }

  const flagged = new Set([...failures.values(), ...unverified.values()].map(keyOf));
  return {
    releaseIdentity,
    checkedAt,
    status: "checked",
    failures: [...failures.values()],
    unverified: [...unverified.values()].filter(
      (item) => ![...failures.values()].some((failure) => keyOf(failure) === keyOf(item)),
    ),
    passed: contract.datasets
      .flatMap((dataset) => dataset.measures.map((measure) => `${dataset.name}.${measure.name}`))
      .filter((key) => !flagged.has(key)).length,
  };
}

/** ClickHouse access for the checks; the defaults are bounded (see `codeDraftCheckAccess`). */
export type CodeDraftCheckAccess = {
  discover(): Promise<DiscoveredSchema>;
  grain(schema: DiscoveredSchema, tables: readonly string[]): Promise<DiscoveredSchema>;
  measures(
    schema: DiscoveredSchema,
    contract: ProtocolDeploymentContractAnyVersion,
  ): Promise<readonly MeasureCheck[]>;
};

export function unavailableCodeDraftChecks(
  releaseIdentity: string,
  reason: string,
  now = new Date(),
): CodeDraftCheckReport {
  return {
    releaseIdentity,
    checkedAt: now.toISOString(),
    status: "unavailable",
    reason,
    failures: [],
    unverified: [],
    passed: 0,
  };
}

/** Discover the sources, run the grain checks, then the measure checks, against this release's contract. */
export async function runCodeDraftChecks(
  contract: ProtocolDeploymentContractAnyVersion,
  releaseIdentity: string,
  access: CodeDraftCheckAccess,
  now = () => new Date(),
): Promise<CodeDraftCheckReport> {
  let schema: DiscoveredSchema;
  try {
    schema = await access.discover();
  } catch {
    return unavailableCodeDraftChecks(
      releaseIdentity,
      "hypequery couldn't read this project's ClickHouse tables, so the number checks didn't run.",
      now(),
    );
  }
  // Grain checks read tables; a SQL-sourced dataset has none and is skipped.
  const sources = [
    ...new Set(contract.datasets.flatMap((dataset) => tableSourceOf(dataset) ?? [])),
  ].filter((source) => schema.tables.some((table) => table.name === source && table.supported));
  try {
    if (sources.length) schema = await access.grain(schema, sources);
  } catch {
    /* Grain checks are optional evidence; the measure checks still run. */
  }
  let measureChecks: readonly MeasureCheck[];
  try {
    measureChecks = await access.measures(schema, contract);
  } catch {
    return unavailableCodeDraftChecks(
      releaseIdentity,
      "hypequery couldn't run the measure checks against ClickHouse.",
      now(),
    );
  }
  return summarizeCodeDraftChecks(
    contract,
    { ...schema, measureChecks },
    releaseIdentity,
    now().toISOString(),
  );
}

/**
 * One plain sentence for the review page and promote refusal. Checks that
 * couldn't run at all are not a pass: the release stays unchecked, and
 * publishing waits until they run.
 */
export function codeDraftChecksBlockedReason(report: CodeDraftCheckReport | null) {
  if (report?.status === "unavailable")
    return `hypequery's number checks haven't run on this draft: ${report.reason} Check again before publishing.`;
  if (!report?.failures.length) return null;
  const measures = new Set(report.failures.map(keyOf)).size;
  return `${measures} measure${measures === 1 ? " fails" : "s fail"} hypequery's number checks. Fix ${measures === 1 ? "it" : "them"} in code and deploy to this draft again.`;
}
