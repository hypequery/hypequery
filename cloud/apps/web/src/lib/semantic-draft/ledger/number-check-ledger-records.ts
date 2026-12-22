import { createHash } from "node:crypto";
import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import { numberCheckFingerprint, numberCheckKey } from "@/lib/semantic-draft/checks/number-checks";
import type { OnboardingEntry } from "./ledger";

/** A member's view of a number is their statement, never independent verification. */
export function numberCheckLedgerEntries(
  schema: DiscoveredSchema,
  contract: ProtocolDeploymentContractAnyVersion,
): OnboardingEntry[] {
  const current = numberCheckFingerprint(contract);
  return (schema.numberChecks ?? []).flatMap((check) => {
    if (check.verdict === "skipped") return [];
    const measure = numberCheckKey(check);
    const entry: Omit<OnboardingEntry, "id"> = {
      logicalKey: `number-check:${measure}`,
      kind: "assumption",
      claim:
        check.verdict === "confirmed"
          ? `A member confirmed ${check.label} for ${check.period} (${check.value}) looks right.`
          : `A member said ${check.label} for ${check.period} should be ${check.expected}, not ${check.value}.`,
      evidence:
        "Member review of a semantic query result on the saved draft; not independent measure verification.",
      proof: { result: check, at: check.at },
      confidence: check.verdict === "confirmed" ? "medium" : "low",
      impact:
        check.verdict === "confirmed"
          ? "Raises confidence that this measure matches how the business counts it."
          : "This measure may not match how the business counts it until the difference is explained.",
      appliesTo: { tables: [], measures: [measure] },
      status: check.fingerprint === current ? "active" : "stale",
      fingerprint: check.fingerprint,
      recordedAt: check.at,
    };
    return [
      {
        ...entry,
        id: createHash("sha256")
          .update(JSON.stringify({ ...entry, recordedAt: undefined }))
          .digest("hex"),
      },
    ];
  });
}
