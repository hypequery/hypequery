import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  saved: vi.fn(),
  published: vi.fn(),
  working: vi.fn(),
  eligibility: vi.fn(),
  codeChecks: vi.fn(),
  savedContext: vi.fn(),
  projectTables: vi.fn(),
}));
vi.mock("@/lib/customer-access/project-tables-store", () => ({
  readProjectTables: mocks.projectTables,
}));
vi.mock("./code-draft-check-store", () => ({ readCodeDraftChecks: mocks.codeChecks }));
vi.mock("@/lib/semantic-draft/evidence/ledger-store", () => ({ readDraftLedger: async () => [] }));
vi.mock("@/lib/semantic-draft/eligibility/publication-eligibility", () => ({
  publicationEligibility: mocks.eligibility,
}));
vi.mock("@/lib/contracts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/contracts")>()),
  prepareAuthoredContract: (contract: unknown) => ({
    identity: JSON.stringify(contract),
  }),
}));
vi.mock("@/lib/control-plane/postgres", () => ({
  readVerifiedStoredDeploymentRelease: mocks.saved,
}));
vi.mock("@/lib/control-plane/active-contract", () => ({
  readPublishedDeploymentContract: mocks.published,
  readBundleBusinessContext: mocks.savedContext,
}));
vi.mock("@/lib/semantic-draft/draft/store", () => ({ readDraft: mocks.working }));
vi.mock("@/lib/semantic-draft/publish/publish", () => ({
  draftIdentityOf: (contract: unknown) => JSON.stringify(contract),
}));
vi.mock("@/lib/semantic-draft/tools/tools", () => ({ EMPTY_CONTRACT: { datasets: [] } }));
vi.mock("@/lib/control-plane/deployment-guard-store", () => ({
  readCurrentDeploymentGuardState: async () => ({ cloudAuthored: false }),
}));
vi.mock("./versions", () => ({ versionForActivation: async () => ({ label: "v1" }) }));
import { readDraftReview } from "./draft-review";
import { businessContextIdentity } from "@/lib/semantic-draft/draft/business-context";
import type { BusinessProfile } from "@/lib/semantic-draft/draft/business-profile";
const contract = (label: string) => ({
  kind: "hypequery-deployment",
  version: 2,
  datasets: [
    {
      name: "orders",
      source: "orders",
      measures: [{ name: "revenue", aggregation: "sum", field: "amount", label }],
      dimensions: [],
      filters: [],
      relationships: [],
    },
  ],
});
const before = contract("Revenue"),
  after = contract("Net revenue");
/** A saved release: its manifest names the business context it carries, as a save writes it. */
const savedRelease = (savedContract: unknown, profile: BusinessProfile = {}) => {
  const identity = businessContextIdentity(profile);
  return {
    projectId: "project",
    releaseIdentity: "saved",
    bundle: {
      contract: savedContract,
      manifest: identity ? { businessContext: { identity } } : {},
    },
  };
};
const auth = {
  draftId: "draft",
  publishedVersionCounter: 1,
  named: {
    name: "Revenue update",
    source: "chat",
    latestReleaseIdentity: "saved",
    baseRevision: "revision",
  },
  target: {
    project: { id: "project", currentRevision: "revision" },
    target: { project: "project", environment: "production" },
  },
} as unknown as Parameters<typeof readDraftReview>[0];
beforeEach(() => {
  vi.clearAllMocks();
  mocks.eligibility.mockImplementation((draft) => ({
    contract: draft.contract,
    held: [],
    ready: [],
    blockingReasons: [],
  }));
  mocks.saved.mockResolvedValue(savedRelease(before));
  mocks.published.mockResolvedValue({ deployment: before });
  mocks.working.mockResolvedValue({ contract: after, revision: 2, archived: false });
  mocks.codeChecks.mockResolvedValue(null);
  mocks.savedContext.mockResolvedValue(undefined);
});
const context = (glossary: { term: string; meaning: string }[]) => ({
  kind: "hypequery-business-context",
  version: 1,
  glossary,
});
it("compares the documents that publish with Production's", async () => {
  mocks.published.mockResolvedValue({
    deployment: before,
    businessContext: context([{ term: "Order", meaning: "A paid order." }]),
  });
  // Unsaved contract changes: the working copy's profile is what publishes.
  mocks.working.mockResolvedValue({
    contract: after,
    revision: 2,
    archived: false,
    businessProfile: { glossary: [{ term: "Order", meaning: "Any order." }] },
  });
  expect((await readDraftReview(auth))?.documents.changes).toMatchObject([
    { name: "Order", change: "modified", before: "A paid order.", after: "Any order." },
  ]);
  // Nothing unsaved: the saved bundle's business context is what publishes.
  const paid = { glossary: [{ term: "Order", meaning: "A paid order." }] };
  mocks.saved.mockResolvedValue(savedRelease(before, paid));
  mocks.working.mockResolvedValue({
    contract: before,
    revision: 2,
    archived: false,
    businessProfile: paid,
  });
  mocks.savedContext.mockResolvedValue(context([{ term: "Order", meaning: "A paid order." }]));
  expect((await readDraftReview(auth))?.documents.changes).toEqual([]);
});
it("fails rather than show every document removed when the saved one can't be read", async () => {
  const paid = { glossary: [{ term: "Order", meaning: "A paid order." }] };
  mocks.published.mockResolvedValue({
    deployment: before,
    businessContext: context(paid.glossary),
  });
  mocks.saved.mockResolvedValue(savedRelease(before, paid));
  mocks.working.mockResolvedValue({
    contract: before,
    revision: 2,
    archived: false,
    businessProfile: paid,
  });
  mocks.savedContext.mockResolvedValue(undefined);
  expect(await readDraftReview(auth)).toBeUndefined();
});
describe("document-only edits after a save", () => {
  const paid = { glossary: [{ term: "Order", meaning: "A paid order." }] };
  const anyOrder = { glossary: [{ term: "Order", meaning: "Any order." }] };
  beforeEach(() => {
    mocks.published.mockResolvedValue({ deployment: before });
    // The draft was saved (and is ready) with the "A paid order." glossary.
    mocks.saved.mockResolvedValue(savedRelease(after, paid));
    mocks.savedContext.mockResolvedValue(context(paid.glossary));
  });
  const working = (businessProfile: BusinessProfile) =>
    mocks.working.mockResolvedValue({
      contract: after,
      revision: 3,
      archived: false,
      businessProfile,
    });

  it("counts a changed glossary as working changes, so Publish saves first", async () => {
    working(anyOrder);
    const review = await readDraftReview(auth);
    expect(review).toMatchObject({
      workingChanges: true,
      canPrepare: true,
      canPublish: false,
      status: "changes",
    });
    // The documents that would publish are the working copy's, not the saved bundle's.
    expect(review?.documents.changes).toMatchObject([
      { name: "Order", change: "added", after: "Any order." },
    ]);
  });

  it("has nothing to save when neither the model nor the documents changed", async () => {
    working(paid);
    expect(await readDraftReview(auth)).toMatchObject({
      workingChanges: false,
      canPrepare: false,
      canPublish: true,
      status: "ready",
    });
  });

  it("ignores whitespace and blank fields, which publish the same document", async () => {
    working({
      summary: "   ",
      goals: [" ", ""],
      glossary: [{ term: "  Order ", meaning: "A paid order.\n" }],
    });
    expect(await readDraftReview(auth)).toMatchObject({ workingChanges: false, canPublish: true });
  });
});
it("holds a code draft whose saved release fails a number check", async () => {
  const code = { ...auth, named: { ...auth.named, source: "code" } } as typeof auth;
  mocks.saved.mockResolvedValue(savedRelease(after));
  // Not checked yet: Publish waits while the review page runs the checks.
  expect(await readDraftReview(code)).toMatchObject({
    codeChecks: null,
    codeChecksPending: true,
    blockedReason: null,
    canPublish: false,
  });
  expect(mocks.working).not.toHaveBeenCalled();
  expect(mocks.codeChecks).toHaveBeenCalledWith("saved");
  const failure = {
    dataset: "orders",
    measure: "revenue",
    check: "J1",
    relationship: "customer",
    reason: "Joining customer changes its total, so rows are counted more than once.",
  };
  const report = {
    releaseIdentity: "saved",
    checkedAt: "2026-11-02T12:00:00.000Z",
    status: "checked",
    unverified: [],
  };
  mocks.codeChecks.mockResolvedValue({ ...report, failures: [failure], passed: 0 });
  const held = await readDraftReview(code);
  expect(held).toMatchObject({ codeChecksPending: false, canPublish: false });
  expect(held?.codeChecks?.failures).toEqual([failure]);
  expect(held?.blockedReason).toBe(
    "1 measure fails hypequery's number checks. Fix it in code and deploy to this draft again.",
  );
  mocks.codeChecks.mockResolvedValue({ ...report, failures: [], passed: 1 });
  expect(await readDraftReview(code)).toMatchObject({ blockedReason: null, canPublish: true });
  // A run that couldn't check anything leaves the draft unchecked, not passed.
  mocks.codeChecks.mockResolvedValue({
    ...report,
    status: "unavailable",
    reason: "No connection.",
    failures: [],
    passed: 0,
  });
  expect(await readDraftReview(code)).toMatchObject({
    canPublish: false,
    blockedReason: expect.stringContaining("haven't run"),
  });
});
it("reviews the editor's latest saved edits instead of an older staging snapshot", async () => {
  const review = await readDraftReview(auth);
  expect(review?.after).toEqual(after);
  expect(review?.diff.changes.some((change) => change.name === "revenue")).toBe(true);
  expect(review).toMatchObject({
    workingChanges: true,
    canPublish: false,
    canPrepare: true,
    workingRevision: 2,
    workingIdentity: JSON.stringify(after),
  });
});
it("doesn't call unsaved changes held: no held message without held measures", async () => {
  // Working edits not staged yet, nothing held.
  const review = await readDraftReview(auth);
  expect(review?.blockedReason).toBeNull();
  expect(review?.readyOnly).toBe(false);
});
it("says what the first Publish can do with held measures", async () => {
  mocks.saved.mockResolvedValue(savedRelease(after));
  mocks.eligibility.mockImplementation(() => ({
    contract: before,
    held: [{ dataset: "orders", measure: "refunds" }],
    ready: [],
    blockingReasons: [],
  }));
  // Before the first publish there is no Production: verification decides what goes live.
  const first = {
    ...auth,
    publishedVersionCounter: 0,
    named: { ...auth.named, baseRevision: null },
    target: { ...auth.target, project: { id: "project", currentRevision: null } },
  } as unknown as Parameters<typeof readDraftReview>[0];
  const review = await readDraftReview(first);
  expect(review?.readyOnly).toBe(true);
  expect(review?.blockedReason).toContain("Publish sends the others live");
  mocks.eligibility.mockImplementation(() => ({
    contract: null,
    held: [{ dataset: "orders", measure: "refunds" }],
    ready: [],
    blockingReasons: ["Fix the orders dataset first."],
  }));
  const blocked = await readDraftReview(first);
  expect(blocked?.readyOnly).toBe(false);
  expect(blocked?.blockedReason).toContain("Fix the orders dataset first.");
});
it("holds nothing back for unverified measures once the project has published", async () => {
  mocks.saved.mockResolvedValue(savedRelease(after));
  mocks.eligibility.mockImplementation(() => ({
    contract: null,
    held: [{ dataset: "orders", measure: "refunds" }],
    ready: [],
    blockingReasons: [],
  }));
  const review = await readDraftReview(auth);
  expect(review).toMatchObject({ blockedReason: null, readyOnly: false, heldMeasures: [] });
});
it("allows reviewing a working draft before its first staging snapshot", async () => {
  const review = await readDraftReview({
    ...auth,
    named: { ...auth.named, latestReleaseIdentity: null },
  });
  expect(mocks.saved).not.toHaveBeenCalled();
  expect(review).toMatchObject({ after, canPrepare: true, canPublish: false });
});
it("requires validation of the current edits before publishing and prevents stale preparation", async () => {
  mocks.saved.mockResolvedValue(savedRelease(after));
  expect(await readDraftReview(auth)).toMatchObject({
    canPublish: true,
    canPrepare: false,
    workingChanges: false,
  });
  mocks.saved.mockResolvedValue(savedRelease(before));
  expect(
    await readDraftReview({ ...auth, named: { ...auth.named, baseRevision: "old" } }),
  ).toMatchObject({ canPublish: false, canPrepare: false, workingChanges: true });
});

it("compares the selected draft against current production rather than its older base", async () => {
  const production = contract("Current production");
  mocks.published.mockResolvedValue({ deployment: production });
  const selected = {
    ...auth,
    draftId: "selected-draft",
    named: { ...auth.named, baseRevision: "older-production" },
  };
  const review = await readDraftReview(selected);
  expect(mocks.working).toHaveBeenCalledWith("project", "selected-draft");
  expect(mocks.published).toHaveBeenCalledWith(auth.target.target, "revision");
  expect(review?.before).toEqual(production);
  expect(review?.after).toEqual(after);
  expect(review?.diff.changes[0]?.fields).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        field: "label",
        before: "Current production",
        after: "Net revenue",
      }),
    ]),
  );
});
it("warns about customers' rows any key could read, without blocking", async () => {
  const unscoped = contract("Revenue");
  Object.assign(unscoped.datasets[0]!, {
    tenant: { kind: "not-required" },
    endpoint: {
      access: { kind: "authenticated", roles: [], scopes: [] },
      tenant: { kind: "not-required" },
    },
    dimensions: [
      { name: "tenant", type: "string", source: { kind: "column", column: "tenant_id" } },
    ],
  });
  mocks.saved.mockResolvedValue(savedRelease(unscoped));
  mocks.working.mockResolvedValue({ contract: unscoped, revision: 2, archived: false });
  expect(await readDraftReview(auth)).toMatchObject({
    unscopedDatasets: [{ dataset: "orders", column: "tenant_id", via: null }],
    canPublish: true,
    blockedReason: null,
  });
});
it("warns only about what publishes when just the ready measures can go live", async () => {
  const dataset = (name: string) => ({
    ...contract("Revenue").datasets[0]!,
    name,
    tenant: { kind: "not-required" },
    endpoint: { tenant: { kind: "not-required" } },
    dimensions: [{ name: "tenant", source: { kind: "column", column: "tenant_id" } }],
  });
  const whole = { ...before, datasets: [dataset("orders"), dataset("held")] };
  const first = {
    ...auth,
    named: { ...auth.named, baseRevision: null },
    target: { ...auth.target, project: { ...auth.target.project, currentRevision: null } },
  } as typeof auth;
  mocks.saved.mockResolvedValue(savedRelease(whole));
  mocks.working.mockResolvedValue({ contract: whole, revision: 2, archived: false });
  mocks.eligibility.mockReturnValue({
    contract: { ...whole, datasets: [dataset("orders")] },
    held: [{ dataset: "held", measure: "revenue", reasons: [], issueIds: [] }],
    ready: [{ dataset: "orders", measure: "revenue" }],
    blockingReasons: [],
  });
  expect(await readDraftReview(first)).toMatchObject({
    readyOnly: true,
    unscopedDatasets: [{ dataset: "orders" }],
  });
});
it("warns when the table has a customer column the dataset leaves out", async () => {
  const unscoped = contract("Revenue");
  Object.assign(unscoped.datasets[0]!, {
    tenant: { kind: "not-required" },
    endpoint: { tenant: { kind: "not-required" } },
  });
  mocks.saved.mockResolvedValue(savedRelease(unscoped));
  mocks.working.mockResolvedValue({
    contract: unscoped,
    revision: 2,
    archived: false,
    schema: { tables: [{ name: "orders", columns: [{ name: "amount" }, { name: "tenant_id" }] }] },
  });
  expect((await readDraftReview(auth))?.unscopedDatasets).toEqual([
    { dataset: "orders", column: "tenant_id", via: null },
  ]);
});
it("finds a code draft's left-out customer column in the project's scan", async () => {
  const unscoped = contract("Revenue");
  Object.assign(unscoped.datasets[0]!, {
    tenant: { kind: "not-required" },
    endpoint: { tenant: { kind: "not-required" } },
  });
  mocks.saved.mockResolvedValue(savedRelease(unscoped));
  mocks.projectTables.mockResolvedValue({
    tables: [{ name: "orders", columns: [{ name: "tenant_id" }] }],
  });
  const code = { ...auth, named: { ...auth.named, source: "code" } } as typeof auth;
  expect((await readDraftReview(code))?.unscopedDatasets).toEqual([
    { dataset: "orders", column: "tenant_id", via: null },
  ]);
  expect(mocks.projectTables).toHaveBeenCalledWith("project");
});
