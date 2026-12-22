import { joinLabel } from "@/lib/semantic-draft/contract/join-label";
import { createHash } from "node:crypto";
import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import { joinCandidateFingerprint } from "@hypequery/onboard-engine/join-candidates";
import type { OnboardingEntry } from "./ledger";

/** Candidate observations are not M/J verification and cannot increase confidence. */
export function joinLedgerEntries(
  schema: DiscoveredSchema,
  contract: ProtocolDeploymentContractAnyVersion,
): OnboardingEntry[] {
  return (schema.joinCandidates?.candidates ?? []).map((candidate) => {
    const accepted = candidate.decision?.kind === "accepted";
    const dataset = accepted
      ? contract.datasets.find(
          (item) =>
            item.name === candidate.decision?.dataset &&
            item.relationships.some(
              (relation) => relation.name === candidate.decision?.relationship,
            ),
        )
      : undefined;
    const entry: Omit<OnboardingEntry, "id"> = {
      logicalKey: `join-candidate:${candidate.id}`,
      kind:
        candidate.decision?.kind === "rejected" || candidate.outcome === "rejected"
          ? "rejected"
          : accepted
            ? "decision"
            : "assumption",
      claim: `${joinLabel(candidate)}: ${candidate.decision?.kind ?? candidate.outcome}. ${candidate.reason}`,
      evidence:
        "Metadata hint and bounded containment/cardinality observation; no automatic relationship or whole-table child coverage is implied.",
      proof: candidate.proof
        ? {
            sql: candidate.proof.sql,
            result: {
              ...candidate.proof.result,
              scope: candidate.scope,
              cardinality: candidate.cardinality,
              denseIntegerDecoy: candidate.denseIntegerDecoy,
              fanOutProof: candidate.fanOutProof,
            },
            at: candidate.proof.at,
          }
        : null,
      confidence: "medium",
      impact:
        "Only explicit acceptance plus a separate complete passed J1 check can add this relationship to the draft. Publication remains independently gated.",
      appliesTo: {
        tables: [],
        measures: dataset?.measures.map((measure) => `${dataset.name}.${measure.name}`) ?? [],
      },
      status: candidate.fingerprint === joinCandidateFingerprint(schema) ? "active" : "stale",
      fingerprint: candidate.fingerprint,
      recordedAt: candidate.decision?.at ?? candidate.proof?.at ?? schema.joinCandidates!.at,
    };
    return {
      ...entry,
      id: createHash("sha256")
        .update(JSON.stringify({ ...entry, recordedAt: undefined }))
        .digest("hex"),
    };
  });
}
