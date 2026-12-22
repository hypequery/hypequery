import { createHash } from "node:crypto";
import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import { measureCheckFingerprint } from "@hypequery/onboard-engine/measure-checks";
import type { OnboardingEntry } from "./ledger";

export function columnSemanticsEntries(
  schema: DiscoveredSchema,
  contract: ProtocolDeploymentContractAnyVersion,
): OnboardingEntry[] {
  const report = schema.columnSemantics;
  if (!report) return [];
  const modelFingerprint = measureCheckFingerprint(contract, schema);
  const sourceFingerprint = measureCheckFingerprint({ ...contract, datasets: [] }, schema);
  const observations = report.observations.map((observation) => {
    const stale =
      observation.fingerprint !==
      (observation.check === "dictionary" || observation.check === "T1"
        ? sourceFingerprint
        : modelFingerprint);
    const entry: Omit<OnboardingEntry, "id"> = {
      logicalKey: `semantics:${observation.id}`,
      kind: observation.check === "dictionary" ? "fact" : "assumption",
      claim:
        observation.check === "dictionary"
          ? observation.status === "skipped"
            ? "No value dictionary was retained."
            : "A bounded customer-only value dictionary is available for review."
          : observation.check === "T1" && observation.status !== "skipped"
            ? observation.status === "finding"
              ? `Some sampled tenants have rows in more than one ${observation.column} value.`
              : `Each sampled tenant uses a single ${observation.column} value.`
            : observation.check === "M3" && observation.status === "finding"
              ? "Matching sampled rows contain more than one unit, currency or timezone value."
              : "Business meaning and rollup semantics remain provisional.",
      evidence:
        observation.status === "skipped"
          ? "The check could not establish semantics; no verification is claimed."
          : "Server-computed bounded sample observation; never full-table verification.",
      proof: observation.proof,
      confidence: stale || observation.status === "finding" ? "low" : "medium",
      ...(observation.check === "dictionary" ? {} : { confidenceCeiling: "medium" as const }),
      impact:
        observation.status === "finding"
          ? "Resolve the mixed-unit definition before publishing this measure."
          : "Review sampled counts and aggregate contributions in column semantics.",
      appliesTo:
        observation.dataset && observation.measure
          ? { tables: [], measures: [`${observation.dataset}.${observation.measure}`] }
          : { tables: [observation.table], measures: [] },
      status: stale ? "stale" : "active",
      fingerprint: observation.fingerprint,
      recordedAt: observation.proof?.at ?? report.checkedAt,
      ...(observation.status === "skipped"
        ? {
            check: {
              id: observation.check,
              outcome: "skipped" as const,
              reason: observation.reason,
            },
          }
        : {}),
    };
    return { ...entry, id: createHash("sha256").update(JSON.stringify(entry)).digest("hex") };
  });
  const bindings = (report.unitBindings ?? []).map((binding) => {
    const entry: Omit<OnboardingEntry, "id"> = {
      logicalKey: `semantics:unit-binding:${binding.dataset}.${binding.measure}`,
      kind: "decision",
      claim: `The reviewer bound ${binding.dataset}.${binding.measure} to unit field ${binding.column}.`,
      evidence:
        "Explicit business interpretation selected by a project member; not independently verified.",
      proof: null,
      confidence: "medium",
      confidenceCeiling: "medium",
      impact: "The bound unit field is checked for mixed values before aggregating.",
      appliesTo: { tables: [], measures: [`${binding.dataset}.${binding.measure}`] },
      status: "active",
      fingerprint: report.fingerprint,
      recordedAt: report.checkedAt,
    };
    return { ...entry, id: createHash("sha256").update(JSON.stringify(entry)).digest("hex") };
  });
  return [
    ...observations,
    ...bindings,
    ...(report.unprofiledChecks || report.unprofiledColumns
      ? [
          {
            id: createHash("sha256")
              .update(`coverage:${report.fingerprint}:${report.checkedAt}`)
              .digest("hex"),
            logicalKey: "semantics:coverage",
            kind: "assumption" as const,
            claim: "Some column semantics were outside the review budget.",
            evidence: "Explicit incomplete coverage; no verification claimed.",
            proof: null,
            confidence: "medium" as const,
            confidenceCeiling: "medium" as const,
            impact: "Unchecked column meanings remain provisional.",
            appliesTo: { tables: report.tables, measures: [] },
            status: "active" as const,
            fingerprint: report.sourceFingerprint,
            recordedAt: report.checkedAt,
          },
        ]
      : []),
  ];
}
