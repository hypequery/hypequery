/** A member's answer to one onboarding issue, as stored on the draft. */
export type OnboardingResolution = {
  issueId: string;
  fingerprint: string;
  table: string;
  kind: "decision" | "rejected" | "assumption";
  answer: "approve" | "reject" | "later";
  claim: string;
  alternative?: string;
  hold: boolean;
  userId: string;
  recordedAt: string;
  /** Captured once when answered; schema changes reopen the evidence. */
  schemaFingerprint?: string;
};
