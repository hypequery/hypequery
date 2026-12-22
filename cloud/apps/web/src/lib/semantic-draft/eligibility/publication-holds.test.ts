import { describe, expect, it, vi } from "vitest";
import type { SemanticDraft } from "../draft/draft-record";

vi.mock("@hypequery/onboard-engine/measure-checks", () => ({
  measureCheckFingerprint: () => "current",
}));
vi.mock("./publication-eligibility", () => ({
  publicationEligibility: () => ({
    held: [
      {
        dataset: "invoices",
        measure: "paid_amount",
        reasons: ["M1: a", "M2: b", "S1: c", "J1: d"],
        issueIds: [],
        needsConfirmation: ["M1"],
        confirmable: true,
      },
    ],
  }),
}));
const { publicationHolds } = await import("./publication-holds");

const draft = (fingerprint: string) =>
  ({ contract: {}, schema: { measureChecks: [{ fingerprint }] } }) as unknown as SemanticDraft;

describe("publication holds for the assistant", () => {
  it("reports the real holds, with a few reasons each, once checks are current", () => {
    expect(publicationHolds(draft("current"), [])).toEqual({
      checked: true,
      blocksPublishing: true,
      held: [
        {
          dataset: "invoices",
          measure: "paid_amount",
          reasons: ["M1: a", "M2: b", "S1: c"],
          confirmable: true,
        },
      ],
    });
  });
  it("says staging hasn't checked yet instead of listing every measure as held", () => {
    expect(publicationHolds(draft("stale"), [])).toMatchObject({ checked: false });
  });
  it("calls them unverified, not blocking, once the project has published", () => {
    expect(publicationHolds(draft("current"), [], true)).toMatchObject({
      checked: true,
      blocksPublishing: false,
      note: expect.stringContaining("not blocked"),
    });
  });
});
