import { canonicalJson } from "@/lib/canonical-json";
import type {
  ProtocolDeploymentContractAnyVersion,
  ProtocolDeploymentDatasetAnyVersion,
} from "@hypequery/protocol";
import type { GateResult } from "../checks/gate-types";
import { gateProtocol } from "../checks/gates";
import type { OnboardingEntry } from "@/lib/semantic-draft/ledger/ledger";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import type { MeasureCheckCoverage } from "@hypequery/onboard-engine/measure-checks";
import { confirmedChecks, type MeasureConfirmation } from "../checks/measure-confirmations";
import { relevantEntries } from "../ledger/measure-confidence-ledger";
import { issueTarget } from "../checks/issue-path";
import { isBaseMeasure, isDerivedMeasure, upgradeContract2To3 } from "@/lib/contracts";

/** A structural subset of the independently computed M1/M2/J1 proof. */
export type PublicationCheck = {
  dataset: string;
  measure: string;
  check: string;
  relationship?: string;
  applicable?: boolean;
  outcome: "passed" | "failed" | "skipped";
  reason: string;
  /** A skipped cell a member may confirm: no verifier, too large, or an unbounded profile. */
  coverage?: MeasureCheckCoverage;
  fingerprint: string;
  proof: unknown | null;
};
export type HeldMeasure = {
  dataset: string;
  measure: string;
  reasons: string[];
  issueIds: string[];
  /** Check keys the app cannot run for this measure; a member may confirm them. */
  needsConfirmation: string[];
  /** True when confirming `needsConfirmation` is all that holds this measure. */
  confirmable: boolean;
};
export type PublicationSelection = {
  contract: ProtocolDeploymentContractAnyVersion | null;
  /** `confirmed` lists checks published on a member's confirmation instead of proof. */
  ready: { dataset: string; measure: string; confirmed?: string[] }[];
  held: HeldMeasure[];
  blockingReasons: string[];
};

/**
 * Removal only. Never synthesize fields, endpoints, access, filters or relationships.
 * A shared structural failure holds its dataset; unavailable dependencies hold their users.
 */
export function selectPassingMeasures(input: {
  contract: ProtocolDeploymentContractAnyVersion;
  gates: readonly GateResult[];
  checks: readonly PublicationCheck[];
  fingerprint: string;
  ledger?: readonly OnboardingEntry[];
  issues?: readonly { id: string; measures: readonly string[] }[];
  published?: ProtocolDeploymentContractAnyVersion | null;
  /** Needed to honour confirmations, which are bound to the measure's source tables. */
  schema?: DiscoveredSchema;
  confirmations?: readonly MeasureConfirmation[];
}): PublicationSelection {
  const { contract, checks } = input;
  const reasons = new Map<string, Set<string>>();
  /** Reasons a confirmation cannot clear; absent for a measure held only by missing verifiers. */
  const blockers = new Map<string, Set<string>>();
  const needs = new Map<string, Set<string>>();
  const confirmedUse = new Map<string, Set<string>>();
  const blockedDatasets = new Map<string, Set<string>>();
  const key = (dataset: string, measure: string) => `${dataset}.${measure}`;
  const add = (map: Map<string, Set<string>>, id: string, value: string) => {
    if (!map.has(id)) map.set(id, new Set());
    map.get(id)!.add(value);
  };
  /** With `confirmKey`, the hold is only a missing verifier, cleared by a current confirmation. */
  const hold = (dataset: string, measure: string, reason: string, confirmKey?: string) => {
    const id = key(dataset, measure);
    if (confirmKey) {
      if (
        confirmedChecks(input.confirmations, contract, input.schema, dataset, measure).has(
          confirmKey,
        )
      ) {
        add(confirmedUse, id, confirmKey);
        return;
      }
      add(needs, id, confirmKey);
    } else add(blockers, id, reason);
    add(reasons, id, reason);
  };
  const noVerifier = (cell: PublicationCheck) =>
    cell.applicable !== false &&
    cell.outcome === "skipped" &&
    cell.coverage !== undefined &&
    cell.fingerprint === input.fingerprint;
  const blockDataset = (dataset: string, reason: string) => {
    if (!blockedDatasets.has(dataset)) blockedDatasets.set(dataset, new Set());
    blockedDatasets.get(dataset)!.add(reason);
  };
  const blockAll = (reason: string) =>
    contract.datasets.forEach((dataset) => blockDataset(dataset.name, reason));
  if (!gateProtocol(contract).ok)
    return {
      contract: null,
      ready: [],
      held: contract.datasets.flatMap((dataset) =>
        dataset.measures.map((measure) => ({
          dataset: dataset.name,
          measure: measure.name,
          reasons: ["The full working contract must be valid before selecting a safe subset."],
          issueIds: [],
          needsConfirmation: [],
          confirmable: false,
        })),
      ),
      blockingReasons: ["Resolve invalid contract dependencies before publishing a subset."],
    };
  for (const gate of input.gates) {
    if (gate.ok) continue;
    for (const issue of gate.issues) {
      // These carry no independent failure; the earlier specific issues still apply below.
      if (
        issue.path === "$" &&
        ["Fix the earlier checks first.", "Fix the contract first."].includes(issue.message)
      )
        continue;
      const { dataset, measure } = issueTarget(contract, issue.path);
      if (dataset && measure) hold(dataset.name, measure.name, issue.message);
      else if (dataset) blockDataset(dataset.name, issue.message);
      else blockAll(issue.message);
    }
  }
  for (const dataset of contract.datasets) {
    // A dependency-only dataset may keep a relationship only with current row-level proof.
    for (const relation of dataset.relationships.filter((relation) => relation.queryable)) {
      const cells = checks.filter(
        (cell) =>
          cell.dataset === dataset.name &&
          cell.check === "J1" &&
          cell.relationship === relation.name,
      );
      const currentPassed = (cell: PublicationCheck) =>
        cell.applicable !== false &&
        cell.outcome === "passed" &&
        cell.fingerprint === input.fingerprint &&
        Boolean(cell.proof);
      // A join the app cannot check at all is left to each measure's confirmation below.
      const unverifiable =
        cells.length > 0 && cells.every((cell) => currentPassed(cell) || noVerifier(cell));
      if (
        (!cells.some(currentPassed) && !unverifiable) ||
        cells.some((cell) => cell.outcome === "failed")
      )
        blockDataset(
          dataset.name,
          `Relationship ${relation.name} has no current passed row fan-out proof.`,
        );
      for (const measure of dataset.measures) {
        const measureCells = cells.filter((cell) => cell.measure === measure.name);
        const cell = measureCells.find((cell) => !currentPassed(cell));
        if (!measureCells.length || cell)
          hold(
            dataset.name,
            measure.name,
            `J1 ${relation.name}: ${cell?.reason ?? "Required independent join proof is missing."}`,
            measureCells.length &&
              measureCells.every((item) => currentPassed(item) || noVerifier(item))
              ? `J1:${relation.name}`
              : undefined,
          );
      }
    }
    for (const measure of dataset.measures) {
      const relevant = relevantEntries(input.ledger ?? [], dataset, measure.name);
      // Documents no longer show overrides, so a member reviews one with the
      // measure's own confirmation, bound to its current definition; its checks still apply.
      for (const entry of relevant)
        if (entry.document?.state === "pending-model-review")
          hold(
            dataset.name,
            measure.name,
            "An applied document override needs explicit review of changed definitions and fresh independent verification.",
            `D:${entry.document.proposalId}`,
          );
      const required = new Set([
        "M1",
        "M2",
        ...(dataset.tenant.kind === "required" ||
        (dataset.endpoint?.tenant && dataset.endpoint.tenant.kind !== "not-required")
          ? ["S1"]
          : []),
        ...relevant.flatMap((entry) => entry.requiredChecks ?? []),
      ]);
      for (const check of required) {
        // S1 (every counted row has a tenant) is computed with the other checks.
        if (["M1", "M2", "J1", "S1"].includes(check)) {
          const expected =
            check === "J1"
              ? dataset.relationships
                  .filter((relation) => relation.queryable)
                  .map((relation) => relation.name)
              : [undefined];
          for (const relationship of expected) {
            const cells = checks.filter(
              (item) =>
                item.dataset === dataset.name &&
                item.measure === measure.name &&
                item.check === check &&
                item.relationship === relationship,
            );
            const invalid = cells.find(
              (cell) =>
                cell.applicable === false ||
                cell.outcome !== "passed" ||
                cell.fingerprint !== input.fingerprint ||
                !cell.proof,
            );
            if (!cells.length || invalid)
              hold(
                dataset.name,
                measure.name,
                `${check}: ${invalid?.reason ?? "Required independent proof is missing."}`,
                // Results from before S1 existed have no S1 cell; it stays confirmable.
                (check === "S1" && !cells.length) ||
                  (cells.length &&
                    cells.every(
                      (cell) =>
                        noVerifier(cell) ||
                        (cell.outcome === "passed" &&
                          cell.fingerprint === input.fingerprint &&
                          Boolean(cell.proof)),
                    ))
                  ? relationship
                    ? `J1:${relationship}`
                    : check
                  : undefined,
              );
          }
        } else {
          const cells = relevant.filter((entry) => entry.check?.id === check);
          if (
            !cells.length ||
            cells.some(
              (entry) =>
                entry.status !== "active" ||
                entry.kind !== "fact" ||
                entry.confidence !== "high" ||
                entry.check?.outcome !== "passed" ||
                !entry.proof,
            )
          )
            hold(
              dataset.name,
              measure.name,
              cells.length
                ? `${check}: Required current passed proof is missing.`
                : `${check}: this check can't be verified yet.`,
            );
        }
      }
    }
  }
  // Reach a fixed point across dataset relationships and derived measure inputs.
  let changed = true;
  while (changed) {
    changed = false;
    for (const dataset of contract.datasets) {
      const missing = dataset.relationships.find(
        (relation) =>
          !contract.datasets.some((target) => target.name === relation.target) ||
          blockedDatasets.has(relation.target),
      );
      if (missing && !blockedDatasets.has(dataset.name)) {
        blockDataset(
          dataset.name,
          `Relationship ${missing.name} needs unavailable dataset ${missing.target}.`,
        );
        changed = true;
      }
      for (const measure of dataset.measures) {
        const before = reasons.has(key(dataset.name, measure.name));
        for (const reason of blockedDatasets.get(dataset.name) ?? [])
          hold(dataset.name, measure.name, reason);
        if (!isBaseMeasure(measure)) {
          const uses = isDerivedMeasure(measure)
            ? measure.uses
            : [{ alias: measure.name, measure: measure.measure }];
          const dependency = uses.find(
            (use) =>
              reasons.has(key(dataset.name, use.measure)) ||
              !dataset.measures.some((other) => other.name === use.measure),
          );
          if (dependency)
            hold(
              dataset.name,
              measure.name,
              `Depends on held measure ${dataset.name}.${dependency.measure}.`,
            );
        }
        if (!before && reasons.has(key(dataset.name, measure.name))) changed = true;
      }
    }
  }
  const ready = contract.datasets.flatMap((dataset) =>
    dataset.measures
      .filter((measure) => !reasons.has(key(dataset.name, measure.name)))
      .map((measure) => {
        const confirmed = [...(confirmedUse.get(key(dataset.name, measure.name)) ?? [])];
        return {
          dataset: dataset.name,
          measure: measure.name,
          ...(confirmed.length ? { confirmed } : {}),
        };
      }),
  );
  const held = contract.datasets.flatMap((dataset) =>
    dataset.measures.flatMap((measure) => {
      const why = reasons.get(key(dataset.name, measure.name));
      return why
        ? [
            {
              dataset: dataset.name,
              measure: measure.name,
              reasons: [...why],
              issueIds: (input.issues ?? [])
                .filter((issue) => issue.measures.includes(key(dataset.name, measure.name)))
                .map((issue) => issue.id),
              needsConfirmation: [...(needs.get(key(dataset.name, measure.name)) ?? [])],
              confirmable:
                Boolean(needs.get(key(dataset.name, measure.name))?.size) &&
                !blockers.has(key(dataset.name, measure.name)),
            },
          ]
        : [];
    }),
  );
  const roots = new Set([
    ...ready.map((item) => item.dataset),
    ...contract.datasets
      .filter((dataset) => !dataset.measures.length && !blockedDatasets.has(dataset.name))
      .map((dataset) => dataset.name),
  ]);
  const retained = new Set(roots);
  let expanded = true;
  while (expanded) {
    expanded = false;
    for (const dataset of contract.datasets.filter((dataset) => retained.has(dataset.name))) {
      for (const relationship of dataset.relationships)
        if (!retained.has(relationship.target)) {
          retained.add(relationship.target);
          expanded = true;
        }
    }
  }
  const projected = {
    ...contract,
    datasets: contract.datasets
      .filter((dataset) => retained.has(dataset.name))
      .map((dataset) => ({
        ...dataset,
        endpoint: roots.has(dataset.name) ? dataset.endpoint : undefined,
        measures: dataset.measures.filter(
          (measure) => !reasons.has(key(dataset.name, measure.name)),
        ),
      })),
  } as ProtocolDeploymentContractAnyVersion;
  const blockingReasons: string[] = [];
  if (!gateProtocol(projected).ok)
    blockingReasons.push(
      "The passing subset has unresolved contract dependencies. Review the full draft.",
    );
  // Both compared in the contract 3 shape, so a version difference alone isn't a change.
  const publishedDatasets = input.published ? upgradeContract2To3(input.published).datasets : [];
  const projectedDatasets = upgradeContract2To3(projected).datasets;
  for (const published of publishedDatasets) {
    const next = projectedDatasets.find((dataset) => dataset.name === published.name);
    // Key order differs between a published release and a projected draft: compare canonically.
    const structure = (dataset: ProtocolDeploymentDatasetAnyVersion) =>
      canonicalJson({ ...dataset, measures: undefined });
    if (
      !next ||
      structure(next) !== structure(published) ||
      published.measures.some(
        (measure) =>
          canonicalJson(next.measures.find((item) => item.name === measure.name)) !==
          canonicalJson(measure),
      )
    ) {
      blockingReasons.push(
        `The ready measures can't publish on their own, because this draft also changes or removes the published dataset ${published.name}. Clear the held measures, then publish the whole draft.`,
      );
    }
  }
  return {
    contract: ready.length && !blockingReasons.length ? projected : null,
    ready,
    held,
    blockingReasons,
  };
}
