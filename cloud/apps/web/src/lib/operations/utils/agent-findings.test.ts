import { describe, expect, it } from "vitest";

import type { FirstPassFinding } from "@hypequery/onboard-engine/first-pass";
import type { OnboardingIssue } from "@/lib/semantic-draft/issues/issues";
import { agentIssues, findingToken, fingerprintsByToken } from "./agent-findings";

const issue = {
  id: "versioned:orders",
  table: "orders",
  fingerprint: JSON.stringify(["versioned:orders", "acme-secret@example.com"]),
  measures: ["orders.revenue"],
  samples: ["acme-secret@example.com"],
} as unknown as OnboardingIssue;

describe("agent findings", () => {
  it("gives agents the safe finding and a token, never the fingerprint", () => {
    const safe = { id: "versioned:orders", table: "orders" } as unknown as FirstPassFinding;
    const [shown] = agentIssues([issue], [safe]);

    expect(shown).toEqual({
      id: "versioned:orders",
      table: "orders",
      token: findingToken(issue.fingerprint),
      measures: ["orders.revenue"],
      answered: null,
    });
    expect(JSON.stringify(shown)).not.toContain("acme-secret");
  });

  it("drops a finding the safe copy left out", () => {
    expect(agentIssues([issue], [])).toEqual([]);
  });

  it("maps an id and token back to the current fingerprint only", () => {
    const map = fingerprintsByToken([issue]);
    expect(map.get(`versioned:orders:${findingToken(issue.fingerprint)}`)).toBe(issue.fingerprint);
    expect(map.get(`versioned:orders:${findingToken("older evidence")}`)).toBeUndefined();
  });
});
