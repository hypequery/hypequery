import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ rows: [] as unknown[] }));
// Every builder step returns the chain; awaiting it yields the rows.
vi.mock("@/db", () => {
  const chain: Record<string, unknown> = {};
  for (const step of ["from", "innerJoin", "leftJoin", "where", "orderBy"])
    chain[step] = () => chain;
  chain.then = (resolve: (rows: unknown[]) => unknown) => resolve(mocks.rows);
  return { db: { select: () => chain } };
});
vi.mock("@/lib/control-plane/drafts", () => ({
  draftStagingUrl: (project: string, id: string) => `https://${project}/${id}`,
}));
vi.mock("@hypequery/onboard-engine/endpoint-paths", () => ({
  withEndpointPaths: (contract: unknown) => contract,
}));
vi.mock("@/lib/contracts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/contracts")>()),
  prepareAuthoredContract: (contract: unknown) => ({ identity: JSON.stringify(contract) }),
}));

import { businessContextIdentity } from "@/lib/semantic-draft/draft/business-context";
import { listProjectDrafts } from "./drafts";

const contract = { kind: "hypequery-deployment", version: 2, datasets: [] };
const paid = { glossary: [{ term: "Order", meaning: "A paid order." }] };
const row = (businessProfile: object) => ({
  id: "draft",
  archivedAt: null,
  name: "Revenue",
  createdByUserId: "user",
  baseRevision: "revision",
  source: "chat",
  latestReleaseIdentity: "saved",
  updatedAt: new Date("2026-11-23T00:00:00Z"),
  project: "project",
  currentRevision: "revision",
  // The saved release is the live one.
  currentReleaseIdentity: "saved",
  workingContract: contract,
  workingBusinessProfile: businessProfile,
  workingArchivedAt: null,
  savedContractIdentity: JSON.stringify(contract),
  savedContextIdentity: businessContextIdentity(paid),
  wasActive: true,
});

beforeEach(() => {
  mocks.rows = [];
});

it("calls a live draft live while its documents match the saved release", async () => {
  mocks.rows = [row(paid)];
  expect((await listProjectDrafts("project-a"))[0]).toMatchObject({ state: "live" });
});

it("shows a document-only edit to a live draft as changes", async () => {
  mocks.rows = [row({ glossary: [{ term: "Order", meaning: "Any order." }] })];
  expect((await listProjectDrafts("project-b"))[0]).toMatchObject({
    state: "changes",
    status: "ready",
  });
});

it("ignores whitespace-only document edits", async () => {
  mocks.rows = [row({ summary: " ", glossary: [{ term: " Order", meaning: "A paid order. " }] })];
  expect((await listProjectDrafts("project-c"))[0]).toMatchObject({ state: "live" });
});
