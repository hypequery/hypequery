import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  working: vi.fn(),
  saved: vi.fn(),
  promotion: vi.fn(),
  activate: vi.fn(),
  release: vi.fn(async () => 0),
}));
// The draft row, then the archived lookup after publishing: every select answers it.
vi.mock("@/db", () => {
  const rows = [
    {
      latestReleaseIdentity: "saved",
      source: "chat",
      baseRevision: null,
      projectId: "project",
      project: "acme:analytics",
    },
  ];
  const chain: Record<string, unknown> = {};
  for (const step of ["from", "innerJoin", "where"]) chain[step] = () => chain;
  chain.limit = async () => rows;
  return { db: { select: () => chain } };
});
vi.mock("@/lib/projects/protocol-target", () => ({
  projectProtocolTarget: (project: string) => ({ project, environment: "production" }),
}));
vi.mock("@/lib/control-plane/active-contract", () => ({
  readPublishedDeploymentContract: vi.fn(),
}));
vi.mock("@/lib/control-plane/drafts", () => ({
  withDraftPromotion: (options: unknown, run: () => unknown) => {
    mocks.promotion(options);
    return run();
  },
}));
vi.mock("@/lib/control-plane/postgres", () => ({
  draftPromotionCompleted: vi.fn(),
  postgresDeploymentActivationRegistry: { activate: mocks.activate, current: vi.fn() },
  readVerifiedStoredDeploymentRelease: mocks.saved,
}));
vi.mock("@/lib/control-plane/version-activation", () => ({
  withVersionActivation: (_: unknown, run: () => unknown) => run(),
}));
vi.mock("@/lib/control-plane/deployment-operations", () => ({
  markDeploymentOperationLive: async () => undefined,
}));
vi.mock("@/lib/deployments/code-draft-check-store", () => ({ ensureCodeDraftChecks: vi.fn() }));
vi.mock("@/lib/deployments/versions", () => ({
  versionForActivation: async () => ({ label: "v7", number: 7 }),
}));
vi.mock("@/lib/chat-record/feedback", () => ({ releaseDraftCorrections: mocks.release }));
vi.mock("@/lib/semantic-draft/checks/held-measure-issues", () => ({
  heldMeasureIssues: () => [],
}));
vi.mock("@/lib/semantic-draft/evidence/ledger-store", () => ({
  readDraftLedger: async () => [],
  readDraftLedgerStatus: vi.fn(),
}));
vi.mock("@/lib/semantic-draft/publish/publication-plan", () => ({
  publicationPlan: (draft: { contract: unknown }) => ({
    eligibility: { contract: draft.contract, held: [], blockingReasons: [] },
  }),
}));
vi.mock("@/lib/semantic-draft/publish/publish", () => ({
  draftIdentityOf: (contract: unknown) => JSON.stringify(contract),
}));
vi.mock("@/lib/semantic-draft/draft/store", () => ({ readDraft: mocks.working }));

import { businessContextIdentity } from "@/lib/semantic-draft/draft/business-context";
import { promoteDraft } from "./promote-service";

const contract = { datasets: [{ name: "orders" }] };
const paid = { glossary: [{ term: "Order", meaning: "A paid order." }] };
const anyOrder = { glossary: [{ term: "Order", meaning: "Any order." }] };
const savedWith = (profile: object) => {
  const identity = businessContextIdentity(profile);
  return {
    projectId: "project",
    bundle: { contract, manifest: identity ? { businessContext: { identity } } : {} },
  };
};
const input = {
  organizationId: "org",
  userId: "user",
  draftId: "draft",
  releaseIdentity: "saved",
  expectedRevision: null,
  expectedWorkingRevision: 3,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.activate.mockResolvedValue({ status: "activated", activation: { revision: "r1" } });
});

it("refuses to publish a saved release whose documents the working copy has since changed", async () => {
  mocks.working.mockResolvedValue({
    contract,
    revision: 3,
    archived: false,
    businessProfile: anyOrder,
  });
  mocks.saved.mockResolvedValue(savedWith(paid));
  expect(await promoteDraft(input)).toEqual({ status: "working-changed" });
  expect(mocks.activate).not.toHaveBeenCalled();
});

it("publishes, and archives the working copy, once the documents are saved", async () => {
  mocks.working.mockResolvedValue({
    contract,
    revision: 3,
    archived: false,
    businessProfile: anyOrder,
  });
  // Saved again: the bundle now carries the edited glossary.
  mocks.saved.mockResolvedValue(savedWith(anyOrder));
  expect(await promoteDraft(input)).toMatchObject({ status: "activated" });
  expect(mocks.promotion).toHaveBeenCalledWith(
    expect.objectContaining({ archiveWorkingRevision: 3 }),
  );
});

it("releases the draft's corrections whether it activated a version or its model was already live", async () => {
  mocks.working.mockResolvedValue({
    contract,
    revision: 3,
    archived: false,
    businessProfile: paid,
  });
  mocks.saved.mockResolvedValue(savedWith(paid));
  await promoteDraft(input);
  expect(mocks.release).toHaveBeenLastCalledWith({
    projectId: "project",
    draftId: "draft",
    version: 7,
    releaseIdentity: "saved",
  });
  // A draft whose model was already live is archived as published: its corrections don't wait.
  mocks.activate.mockResolvedValue({ status: "already-active", activation: { revision: "r1" } });
  expect(await promoteDraft(input)).toMatchObject({ status: "already-active" });
  expect(mocks.release).toHaveBeenCalledTimes(2);
});
