import { describe, expect, it } from "vitest";
import { heldGroups, heldReasonDetail, heldReasonLink, plainHeldReason } from "./held-reasons";

describe("plainHeldReason", () => {
  it.each([
    // Each cap reads as itself; the tooltip says what to do.
    [
      "M1: Too large to check: it needs more than the 128 MiB of memory a check may use. Confirm the measure if you have checked this number another way.",
      "Too much memory to check",
    ],
    [
      "S1: Too large to check: the table or query exceeds the memory limit for onboarding checks. Confirm the measure if you have checked this number another way.",
      "Too much memory to check",
    ],
    [
      "J1: Too large to check: it runs longer than the 2 seconds a check may take. Confirm the measure if you have checked this number another way.",
      "Took too long to check",
    ],
    [
      "J1: Too large to check: it would read more than the 2,000,000 rows (256 MiB) a check may read. Confirm the measure if you have checked this number another way.",
      "Too much data to check",
    ],
    ["M1: This check exceeds the verification read limits. Confirm it.", "Too much data to check"],
    [
      "M1: Within one sampled tenant: The sampled rows have no values for this measure, so there was nothing to cross-check.",
      "No values to compare yet",
    ],
    ["M2: This aggregation has no independent route.", "No second way to calculate"],
    [
      "M1: Derived measures need an independent formula verifier.",
      "Calculated from other measures",
    ],
    [
      "M1: Nested measures need an independent multi-stage verifier.",
      "Calculated from other measures",
    ],
    [
      "M1: Window measures need an independent time-series verifier.",
      "Calculated over time from another measure",
    ],
    [
      "M1: Shift measures need an independent time-series verifier.",
      "Calculated over time from another measure",
    ],
    [
      "M1: This table stores aggregate states, which only a merge measure reads correctly; this measure has no independent route.",
      "Pre-aggregated table",
    ],
    ["M2: This engine needs a dedicated verifier.", "Table type can't be checked"],
    [
      "M2: Too few distinct rows for an independent sum reconciliation.",
      "Too few rows to cross-check",
    ],
    [
      "M1: ClickHouse rejected the check query (error 47). No verification claim was made.",
      "ClickHouse error 47",
    ],
    [
      "M1: The check returned a result hypequery couldn't read as one number. No verification claim was made.",
      "Unexpected check result",
    ],
    [
      "M1: Query refused, exceeded a limit, or returned an incomplete/non-numeric result. No verification claim was made.",
      "Unexpected check result",
    ],
    [
      "M1: The verification routes disagree; review the measured difference.",
      "Two calculations disagree",
    ],
    [
      "J1 tenant: The join changes the measure total or multiplies its base rows; hold this relationship.",
      "Join changes the total",
    ],
    ["S1: Required independent proof is missing.", "Customer scoping not checked"],
    [
      "M1: No tenant could be picked to check within: it ran out of time or memory. This cell is unverified.",
      "Couldn't pick a customer to check",
    ],
    [
      "M1: No tenant could be picked to check within. This cell is unverified.",
      "Couldn't pick a customer to check",
    ],
    ["Depends on held measure events.sessions.", "Uses unverified events.sessions"],
    [
      "M1: ClickHouse could not be reached during this check. No verification claim was made.",
      "Lost connection to ClickHouse",
    ],
    ["Relationship tenant has no current passed row fan-out proof.", "Join to tenant not checked"],
    ["M1: Something new.", "Something new."],
  ])("%s", (reason, plain) => {
    expect(plainHeldReason(reason)).toBe(plain);
  });
});

describe("heldReasonDetail", () => {
  it("says why and what to do, for brief reasons with and without a value in them", () => {
    expect(heldReasonDetail("Too much data to check")).toMatch(/^Checking it would read more rows/);
    expect(heldReasonDetail("Too much data to check.")).toMatch(/Accept it if/);
    expect(heldReasonDetail("ClickHouse error 47")).toBe(
      "ClickHouse returned error 47 for the check query. Check again; if it repeats, ask the assistant to look at the measure.",
    );
    expect(heldReasonDetail("Join to tenant not checked")).toMatch(
      /joining tenant keeps the total/,
    );
  });
  it("has nothing to add for reasons it doesn't know", () => {
    expect(heldReasonDetail("Something new.")).toBeUndefined();
    expect(heldReasonDetail("Uses unverified events.sessions")).toBeUndefined();
  });
});

describe("heldGroups", () => {
  it("lists measures under their first reason, largest group first", () => {
    const large = "M1: This check exceeds the verification read limits.";
    const groups = heldGroups([
      {
        dataset: "subscriptions",
        measure: "mrr",
        reasons: ["M2: Too few distinct rows for an independent sum reconciliation."],
      },
      { dataset: "events", measure: "event_count", reasons: [large] },
      { dataset: "events", measure: "sessions", reasons: [large] },
    ]);
    expect(
      groups.map((group) => [group.reason, group.measures.map((item) => item.measure)]),
    ).toEqual([
      ["Too much data to check", ["event_count", "sessions"]],
      ["Too few rows to cross-check", ["mrr"]],
    ]);
  });
});

describe("an unbounded ClickHouse profile", () => {
  const customer =
    "This connection's settings profile sets no time, memory or thread limits and refuses hypequery's, so hypequery doesn't run data checks on it. Apply the recommended profile in Settings → Connection, or confirm this measure.";
  const hosted =
    "hypequery's hosted store isn't limiting this project's queries yet, so checks don't run on it. That's on hypequery's side, not your data; confirm this measure if it looks right.";

  it("asks the member to run the profile in ClickHouse and links to where it is shown", () => {
    const text = plainHeldReason(customer);
    expect(text).toBe("No limits on your ClickHouse profile");
    expect(heldReasonDetail(text)).toMatch(/Run the recommended settings profile in ClickHouse/);
    expect(heldReasonDetail(text)).not.toMatch(/Apply/);
    expect(heldReasonLink(text)).toEqual({
      href: "/settings/clickhouse",
      label: "Settings › Connection",
    });
  });

  it("never tells an upload project to change a profile", () => {
    const text = plainHeldReason(hosted);
    expect(text).toBe("Checks paused on our side");
    expect(`${text} ${heldReasonDetail(text)}`).not.toMatch(/profile|Settings/);
    expect(heldReasonLink(text)).toBeUndefined();
  });
});
