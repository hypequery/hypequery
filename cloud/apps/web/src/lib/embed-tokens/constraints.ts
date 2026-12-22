import {
  parseProtocolQualifiedIdentifier,
  type ProtocolDeploymentDatasetAnyVersion,
  type ProtocolExpression,
} from "@hypequery/protocol";
import { z } from "zod";
import { datasetAllowedFilters } from "@/lib/contracts";
import {
  embedConstraintSchema,
  MAX_EMBED_CONSTRAINTS,
  type EmbedConstraint,
} from "./constraint-schema";

export {
  embedConstraintSchema,
  MAX_EMBED_CONSTRAINT_VALUES,
  MAX_EMBED_CONSTRAINTS,
  type EmbedConstraint,
} from "./constraint-schema";

export const embedConstraintsSchema = z
  .array(embedConstraintSchema)
  .max(MAX_EMBED_CONSTRAINTS)
  .refine(
    (constraints) => new Set(constraints.map((c) => c.filter)).size === constraints.length,
    "Each filter may be constrained once.",
  );

/**
 * The constraints a dataset can't enforce, because it declares no filter of
 * that name or the filter doesn't allow the operator. A query on such a
 * dataset is refused: skipping the constraint would widen what the end user
 * sees.
 */
export function unenforceableConstraints(
  dataset: ProtocolDeploymentDatasetAnyVersion,
  constraints: readonly EmbedConstraint[],
): readonly EmbedConstraint[] {
  // Constraints count toward the dataset's filter ceiling like any filter; if
  // they alone exceed it, no query on this dataset could carry them.
  if (constraints.length > maxDatasetFilters(dataset)) return constraints;
  return constraints.filter((constraint) => {
    const filter = datasetAllowedFilters(dataset).find(
      (candidate) => candidate.name === constraint.filter,
    );
    return !filter || !filter.operators.includes(constraint.operator);
  });
}

/**
 * The most filters one query on this dataset may carry: the contract's own
 * ceiling, or the data plane's default of 100 when it declares none.
 */
export function maxDatasetFilters(dataset: ProtocolDeploymentDatasetAnyVersion): number {
  return Math.min(dataset.limits?.maxFilters ?? 100, 100);
}

/**
 * One constraint as the comparison a query's `filters` carries; filters are
 * AND-combined. An `in` list is a tagged canonical array (RFC 0001), the only
 * literal form the protocol accepts for it.
 */
export function constraintFilter(constraint: EmbedConstraint): ProtocolExpression {
  return {
    kind: "comparison",
    operator: constraint.operator,
    left: { kind: "reference", name: parseProtocolQualifiedIdentifier(constraint.filter) },
    right: {
      kind: "literal",
      value:
        constraint.operator === "in"
          ? { $hypequery: { type: "array", version: 1, values: [...constraint.value] } }
          : constraint.value,
    },
  };
}
