/** An applied document proposal, as the ledger entry it made records it. */
export type DocumentDecision = {
  proposalId: string;
  document: "business" | "glossary" | "model" | "findings";
  section: string;
  change: "comment" | "override";
  contradicts: string[];
  state: "comment" | "pending-model-review" | "reviewed";
};

/** Durable evidence, separate from the assistant's bounded conversational memory. */
export type OnboardingEntry = {
  id: string;
  logicalKey: string;
  kind: "fact" | "decision" | "assumption" | "rejected";
  claim: string;
  evidence: string;
  proof: { sql?: string; result: unknown; at: string } | null;
  confidence: "high" | "medium" | "low";
  confidenceCeiling?: "medium" | "low";
  impact: string;
  appliesTo: { tables: string[]; measures: string[] };
  status: "active" | "stale" | "superseded";
  fingerprint: string;
  recordedAt: string;
  document?: DocumentDecision;
  requiredChecks?: string[];
  /**
   * An Owner's or Admin's confirmation of the measure it applies to: it
   * counts as verification while active (decision 0014, 2026-11-20).
   */
  adminConfirmation?: { checks: string[] };
  check?: {
    id: string;
    outcome: "passed" | "failed" | "skipped";
    relationship?: string;
    applicable?: boolean;
    /** Why a skipped check couldn't run. */
    reason?: string;
  };
};
