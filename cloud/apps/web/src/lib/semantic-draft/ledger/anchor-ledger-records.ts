import { createHash } from "node:crypto";
import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import { anchorFingerprint } from "@/lib/semantic-draft/checks/anchor-search";
import type { OnboardingEntry } from "./ledger";
/** A recognized number is a customer statement, never independent M/J verification. */
export function anchorLedgerEntries(
  schema: DiscoveredSchema,
  contract: ProtocolDeploymentContractAnyVersion,
): OnboardingEntry[] {
  const report = schema.anchorSearch;
  if (!report) return [];
  const entry: Omit<OnboardingEntry, "id"> = {
    logicalKey: `anchor:${report.binding.dataset}.${report.binding.measure}`,
    kind: "assumption",
    claim: `Customer anchor for ${report.binding.dataset}.${report.binding.measure}: ${report.outcome}.`,
    evidence:
      "User-stated metric/period/source explicitly bound to a saved semantic query; not independent measure verification.",
    proof: { result: report, at: report.at },
    confidence: report.outcome === "skipped" ? "low" : "medium",
    impact:
      "Measured alternatives are proposals only. A matching number does not establish the correct business definition or edit the model.",
    appliesTo: { tables: [], measures: [`${report.binding.dataset}.${report.binding.measure}`] },
    status:
      report.fingerprint === anchorFingerprint(contract, report.anchor, schema)
        ? "active"
        : "stale",
    fingerprint: report.fingerprint,
    recordedAt: report.at,
  };
  return [
    {
      ...entry,
      id: createHash("sha256")
        .update(JSON.stringify({ ...entry, recordedAt: undefined }))
        .digest("hex"),
    },
  ];
}
