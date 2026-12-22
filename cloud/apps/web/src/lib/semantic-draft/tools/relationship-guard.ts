import { joinLabel } from "../contract/join-label";
import type {
  ProtocolDatasetRelationship,
  ProtocolDeploymentContractAnyVersion,
} from "@hypequery/protocol";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import { joinProblem, type JoinCheck } from "@hypequery/onboard-engine/join-check";
import type { JoinKey } from "@hypequery/onboard-engine/join-sql";
import { relationshipKeys } from "../contract/relationship-keys";

const same = (a: JoinKey, b: JoinKey) => a.table === b.table && a.column === b.column;

/** Measured join candidates count as evidence too: they ran the same bounded check. */
export function candidateEvidence(schema: DiscoveredSchema): JoinCheck[] {
  const counted = (value: unknown) => (typeof value === "number" ? value : undefined);
  return (schema.joinCandidates?.candidates ?? []).flatMap((candidate): JoinCheck[] =>
    candidate.proof && candidate.outcome !== "skipped"
      ? [
          {
            child: candidate.child,
            parent: candidate.parent,
            status: "measured",
            // The stored reason can name split values: customer-only, so never reused here.
            reason: "",
            childRows: counted(candidate.proof.result.child_rows),
            childKeys: counted(candidate.proof.result.child_keys),
            matchedKeys: counted(candidate.proof.result.matched_keys),
            parentRows: counted(candidate.proof.result.parent_rows),
            parentKeys: counted(candidate.proof.result.parent_keys),
            containment: candidate.containment,
            parentUniqueness: candidate.parentUniqueness,
            unique: candidate.parentUniqueness === 1 && !candidate.repeatedParentKeys,
            ...(candidate.repeatedParentKeys !== undefined
              ? { repeatedKeys: candidate.repeatedParentKeys }
              : {}),
            ...(candidate.fanOutRows !== undefined ? { fanOutRows: candidate.fanOutRows } : {}),
            ...(candidate.split ? { split: candidate.split } : {}),
            ...(candidate.decoyRisk ? { decoyRisk: true } : {}),
          },
        ]
      : [],
  );
}

/**
 * A many-to-one or one-to-one join is added only on check_join evidence that
 * its key is exactly unique and most keys match. Otherwise the model gets the
 * evidence back and asks the user; `userConfirmed` records that they chose to
 * join anyway. Unchanged relationships (an edit to `queryable`) pass.
 */
export function relationshipRefusal(input: {
  before: ProtocolDeploymentContractAnyVersion;
  after: ProtocolDeploymentContractAnyVersion;
  dataset: string;
  relationship: ProtocolDatasetRelationship;
  evidence: readonly JoinCheck[];
  userConfirmed?: boolean;
}): string | null {
  const { relationship } = input;
  if (relationship.kind !== "belongsTo" && relationship.kind !== "hasOne") return null;
  const keys = relationshipKeys(input.after, input.dataset, relationship);
  if (!keys) return null;
  const existing = input.before.datasets
    .find((item) => item.name === input.dataset)
    ?.relationships.some((item) => {
      const old = relationshipKeys(input.before, input.dataset, item);
      return (
        item.kind === relationship.kind &&
        old !== null &&
        same(old.child, keys.child) &&
        same(old.parent, keys.parent)
      );
    });
  if (existing) return null;
  const evidence = [...input.evidence]
    .reverse()
    .find((check) => same(check.child, keys.child) && same(check.parent, keys.parent));
  const pair = joinLabel(keys);
  if (!evidence)
    return `Not added: call check_join for ${pair} first. Never add or refuse a join without its evidence.`;
  const problem = joinProblem(evidence);
  if (!problem || input.userConfirmed) return null;
  const options = evidence.split?.conditional
    ? `"Join for those ${evidence.split.table} rows" and "Don't join"`
    : `"Hold this join" (suggested) and "Join anyway"`;
  return `Not added: ${problem} Don't add or refuse this join yourself: ask the user with ask_user, with this evidence in the question and the options ${options}. If they choose to join, call upsert_relationship again with user_confirmed: true.`;
}

export { relationshipKeys };
