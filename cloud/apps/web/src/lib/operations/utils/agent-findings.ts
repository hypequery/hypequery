import { createHash } from "node:crypto";

import type { FirstPassFinding } from "@hypequery/onboard-engine/first-pass";
import type { OnboardingIssue } from "@/lib/semantic-draft/issues/issues";

/**
 * Onboarding findings as an agent may see them. An issue's
 * fingerprint embeds its evidence, proof and sampled values, so agents get an
 * opaque token for it instead; answers name the token and the server maps it
 * back. The finding itself is the provider-safe copy `schemaForAssistant`
 * produced, so the sample-value policy applies exactly as in the dashboard.
 */

export function findingToken(fingerprint: string): string {
  return createHash("sha256").update(fingerprint).digest("hex").slice(0, 32);
}

export function agentIssues(
  issues: readonly OnboardingIssue[],
  safeFindings: readonly FirstPassFinding[],
) {
  const safe = new Map(safeFindings.map((finding) => [finding.id, finding]));
  return issues.flatMap((issue) => {
    const finding = safe.get(issue.id);
    // A finding the safe copy dropped is never shown.
    if (!finding) return [];
    return [
      {
        ...finding,
        token: findingToken(issue.fingerprint),
        measures: issue.measures,
        answered: issue.resolution
          ? { answer: issue.resolution.answer, hold: issue.resolution.hold }
          : null,
      },
    ];
  });
}

/** The current fingerprint for each `issueId:token`, so answers to changed evidence are refused. */
export function fingerprintsByToken(issues: readonly OnboardingIssue[]) {
  return new Map(
    issues.map((issue) => [`${issue.id}:${findingToken(issue.fingerprint)}`, issue.fingerprint]),
  );
}
