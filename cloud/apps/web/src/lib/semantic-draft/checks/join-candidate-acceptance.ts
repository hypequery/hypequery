import {
  parseProtocolIdentifier,
  type ProtocolDeploymentContractAnyVersion,
} from "@hypequery/protocol";
import { prepareDraftContract } from "@/lib/contracts";
import type { JoinCandidate, JoinHint } from "@hypequery/onboard-engine/join-candidates";
import { joinCandidateFingerprint } from "@hypequery/onboard-engine/join-candidates";
import { resolveFieldColumn, type DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import { tableSourceOf } from "@hypequery/onboard-engine/table-source";
import {
  measureCheckFingerprint,
  type MeasureCheck,
} from "@hypequery/onboard-engine/measure-checks";
import { gateSchemaReferences } from "./gates";

export function declaredJoinHints(contract: ProtocolDeploymentContractAnyVersion): JoinHint[] {
  return contract.datasets.flatMap((child) =>
    child.relationships.flatMap((relationship): JoinHint[] => {
      const parent = contract.datasets.find((dataset) => dataset.name === relationship.target);
      const from = resolveFieldColumn(child, relationship.from),
        to = parent && resolveFieldColumn(parent, relationship.to);
      // A SQL-sourced side reads no table to check the join against.
      const childTable = tableSourceOf(child),
        parentTable = parent && tableSourceOf(parent);
      return childTable && parentTable && from && to
        ? [
            {
              child: { table: childTable, column: from },
              parent: { table: parentTable, column: to },
              source: "declared",
            },
          ]
        : [];
    }),
  );
}

function modelField(
  dataset: ProtocolDeploymentContractAnyVersion["datasets"][number],
  column: string,
) {
  if (resolveFieldColumn(dataset, column) === column) return parseProtocolIdentifier(column);
  const dimension = dataset.dimensions.find(
    (item) =>
      item.source.kind === "column" &&
      item.source.column === column &&
      resolveFieldColumn(dataset, item.name) === column,
  );
  if (!dimension)
    throw new Error(
      "A dimension alias shadows this source column. Expose an unambiguous key dimension before accepting the relationship.",
    );
  return dimension.name;
}

/** Produces a temporary contract only. The caller must get full current J1 proof before persisting. */
export function proposedJoinContract(
  contract: ProtocolDeploymentContractAnyVersion,
  schema: DiscoveredSchema,
  candidate: JoinCandidate,
) {
  if (
    candidate.fingerprint !== joinCandidateFingerprint(schema) ||
    candidate.outcome !== "proposed" ||
    !candidate.proof ||
    candidate.acceptanceBlocked ||
    candidate.decision?.kind === "rejected"
  )
    throw new Error(
      candidate.acceptanceBlocked ??
        "This candidate has no current supported proposal. Check it again.",
    );
  const children = contract.datasets.filter((dataset) => dataset.source === candidate.child.table),
    parents = contract.datasets.filter((dataset) => dataset.source === candidate.parent.table);
  if (children.length !== 1 || parents.length !== 1)
    throw new Error("Create one unambiguous dataset for each table before accepting this join.");
  const child = children[0]!,
    parent = parents[0]!;
  if (!child.measures.length)
    throw new Error("Add measures to the child dataset so the fan-out check can run.");
  if (
    child.relationships.some(
      (relationship) =>
        relationship.target === parent.name &&
        resolveFieldColumn(child, relationship.from) === candidate.child.column &&
        resolveFieldColumn(parent, relationship.to) === candidate.parent.column,
    )
  )
    throw new Error("This relationship already exists. Review it in the data model.");
  // A hierarchy within one dataset is named for its key (`parent_org_id` → `parent_org`): the
  // dataset's own name would read as the table itself in SQL.
  const base =
    child === parent
      ? candidate.child.column.replace(/_(?:id|uuid|ref|key)$/i, "")
      : String(parent.name);
  let name = base;
  for (
    let suffix = 1;
    child.relationships.some((relationship) => relationship.name === name);
    suffix++
  )
    name = `${base.slice(0, 30)}_${suffix}`;
  const relation = {
    name: parseProtocolIdentifier(name),
    kind: "belongsTo" as const,
    target: parent.name,
    from: modelField(child, candidate.child.column),
    to: modelField(parent, candidate.parent.column),
    queryable: true,
  };
  const next = prepareDraftContract({
    ...contract,
    datasets: contract.datasets.map((dataset) =>
      dataset.name === child.name
        ? { ...dataset, relationships: [...dataset.relationships, relation] }
        : dataset,
    ),
  });
  if (!gateSchemaReferences(next, schema).ok)
    throw new Error(
      "The proposed key types or fields cannot be expressed safely by this data model.",
    );
  return { contract: next, dataset: child.name, relationship: relation.name };
}
export function requireJoinFanOutProof(
  input: ReturnType<typeof proposedJoinContract>,
  schema: DiscoveredSchema,
  checks: readonly MeasureCheck[],
) {
  const dataset = input.contract.datasets.find((item) => item.name === input.dataset)!;
  const fingerprint = measureCheckFingerprint(input.contract, schema);
  if (
    !dataset.measures.every((measure) =>
      checks.some(
        (check) =>
          check.check === "J1" &&
          check.dataset === dataset.name &&
          check.relationship === input.relationship &&
          check.measure === measure.name &&
          check.applicable &&
          check.outcome === "passed" &&
          check.proof &&
          check.fingerprint === fingerprint,
      ),
    )
  )
    throw new Error(
      "Every affected measure needs a complete passed J1 fan-out check. The join remains proposed.",
    );
}

/** Contradictory fresh observations invalidate earlier J1 evidence, never manufacture a new J1 result. */
export function withJoinCandidateReport(
  schema: DiscoveredSchema,
  report: import("@hypequery/onboard-engine/join-candidates").JoinCandidateReport,
): DiscoveredSchema {
  const contradicted = report.candidates.filter(
    (candidate) => candidate.decision?.kind === "accepted" && candidate.outcome !== "proposed",
  );
  return {
    ...schema,
    joinCandidates: report,
    ...(schema.measureChecks
      ? {
          measureChecks: schema.measureChecks.filter(
            (check) =>
              !contradicted.some(
                (candidate) =>
                  check.check === "J1" &&
                  check.dataset === candidate.decision?.dataset &&
                  check.relationship === candidate.decision?.relationship,
              ),
          ),
        }
      : {}),
  };
}
