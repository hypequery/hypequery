import { expect, it, vi } from "vitest";

vi.mock("@/lib/contracts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/contracts")>()),
  prepareAuthoredContract: (contract: unknown) => ({ identity: JSON.stringify(contract) }),
}));

import { businessContextIdentity } from "@/lib/semantic-draft/draft/business-context";
import { hasWorkingChanges } from "./draft-status";

const contract = { datasets: [] };
const paid = { glossary: [{ term: "Order", meaning: "A paid order." }] };
const saved = {
  contractIdentity: JSON.stringify(contract),
  contextIdentity: businessContextIdentity(paid),
};

it("has no working changes without a working copy", () => {
  expect(hasWorkingChanges(null, saved)).toBe(false);
});

it("has working changes before the first save", () => {
  expect(hasWorkingChanges({ contract }, { contractIdentity: null, contextIdentity: null })).toBe(
    true,
  );
});

it("has nothing to save when the model and documents match the saved release", () => {
  expect(hasWorkingChanges({ contract, businessProfile: paid }, saved)).toBe(false);
});

it("counts a document-only edit as a working change", () => {
  const edited = { glossary: [{ term: "Order", meaning: "Any order." }] };
  expect(hasWorkingChanges({ contract, businessProfile: edited }, saved)).toBe(true);
  expect(hasWorkingChanges({ contract, businessProfile: {} }, saved)).toBe(true);
  expect(
    hasWorkingChanges({ contract, businessProfile: { ...paid, summary: "Shop." } }, saved),
  ).toBe(true);
  // A release without business context, and a profile that now says something.
  expect(
    hasWorkingChanges(
      { contract, businessProfile: paid },
      { contractIdentity: saved.contractIdentity, contextIdentity: null },
    ),
  ).toBe(true);
});

it("ignores whitespace and blank fields", () => {
  const spaced = {
    summary: "  ",
    caveats: [""],
    kpis: [],
    glossary: [{ term: " Order ", meaning: "\tA paid order.\n" }],
  };
  expect(hasWorkingChanges({ contract, businessProfile: spaced }, saved)).toBe(false);
  // An empty profile matches a bundle that carries no business context.
  expect(
    hasWorkingChanges(
      { contract, businessProfile: { summary: " " } },
      { contractIdentity: saved.contractIdentity, contextIdentity: null },
    ),
  ).toBe(false);
});
