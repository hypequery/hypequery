import { sortKeysDeep } from "@/lib/canonical-json";
import { createHash } from "node:crypto";
import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import { withEndpointPaths } from "@hypequery/onboard-engine/endpoint-paths";
import { lowestVersionShape } from "@hypequery/onboard-engine/contract-versions";
import { datasetAllowedFilters, isDerivedMeasure, isTimeMeasure } from "@/lib/contracts";

/**
 * A member's explicit decision to publish a measure whose listed checks the app cannot run.
 * It never stands in for a failed or unfinished check, only for a missing verifier.
 */
export type MeasureConfirmation = {
  dataset: string;
  measure: string;
  /** Check keys confirmed: `M1`, `M2`, `S1`, `J1:<relationship>` or `D:<document proposal>`. */
  checks: string[];
  fingerprint: string;
  userId: string;
  at: string;
  /**
   * The member was an Owner or Admin when they confirmed: their confirmation
   * counts as verification (decision 0014, 2026-11-20). Absent on older ones.
   */
  byAdmin?: boolean;
};

/**
 * Scoped to what the measure's numbers depend on: its definition and derived inputs, its
 * dataset's source, filters, tenancy and access, its join targets and their tables.
 * Editing unrelated measures, or publishing a subset, keeps a confirmation valid.
 */
export function measureConfirmationFingerprint(
  input: ProtocolDeploymentContractAnyVersion,
  schema: DiscoveredSchema,
  datasetName: string,
  measureName: string,
): string | null {
  // Version-neutral, as `measureCheckFingerprint` is: a draft read in the contract 3
  // shape (with `approximate` markers on merges of approximate states) keeps the
  // fingerprint its contract 2 confirmations were recorded against.
  const contract = lowestVersionShape(withEndpointPaths(input));
  const dataset = contract.datasets.find((item) => item.name === datasetName);
  if (!dataset || !dataset.measures.some((item) => item.name === measureName)) return null;
  const closure = new Set<string>();
  const visit = (name: string) => {
    if (closure.has(name)) return;
    closure.add(name);
    const measure = dataset.measures.find((item) => item.name === name);
    if (measure && isDerivedMeasure(measure)) for (const use of measure.uses) visit(use.measure);
    if (measure && isTimeMeasure(measure)) visit(measure.measure);
  };
  visit(measureName);
  const targets = dataset.relationships.map((relationship) => {
    const target = contract.datasets.find((item) => item.name === relationship.target);
    return target && { name: target.name, source: target.source, tenant: target.tenant };
  });
  const tables = [dataset.source, ...targets.map((target) => target?.source)].map((name) =>
    schema.tables.find((table) => table.name === name),
  );
  return createHash("sha256")
    .update(
      JSON.stringify(
        sortKeysDeep([
          schema.database,
          // Under contract 2's key, so a draft edited in the contract 3 shape keeps
          // the fingerprint its stored confirmations were recorded against.
          {
            ...dataset,
            allowedFilters: undefined,
            filters: datasetAllowedFilters(dataset),
            measures: undefined,
          },
          dataset.measures.filter((item) => closure.has(item.name)),
          targets,
          // Structure only: row counts and sampled stats change without changing meaning.
          tables.map(
            (table) =>
              table && {
                name: table.name,
                engine: table.engine,
                engineMetadata: table.engineMetadata,
                sortingKey: table.sortingKey,
                partitionKey: table.partitionKey,
                columns: table.columns.map(({ name, type }) => ({ name, type })),
              },
          ),
        ]),
      ),
    )
    .digest("hex");
}

/** Confirmed check keys for a measure, only while the confirmation matches its current scope. */
export function confirmedChecks(
  confirmations: readonly MeasureConfirmation[] | undefined,
  contract: ProtocolDeploymentContractAnyVersion,
  schema: DiscoveredSchema | undefined,
  dataset: string,
  measure: string,
): ReadonlySet<string> {
  if (!schema || !confirmations?.length) return new Set();
  const fingerprint = measureConfirmationFingerprint(contract, schema, dataset, measure);
  const found = [...confirmations]
    .reverse()
    .find((item) => item.dataset === dataset && item.measure === measure);
  return found && found.fingerprint === fingerprint ? new Set(found.checks) : new Set();
}
