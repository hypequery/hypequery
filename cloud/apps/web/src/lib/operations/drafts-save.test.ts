import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  saveWorkingDraft: vi.fn(),
  loadOrCreateDraft: vi.fn(),
  openDraftSession: vi.fn(),
  loadDraftResource: vi.fn(),
  readDraftReview: vi.fn(),
}));

vi.mock("@/lib/billing/organization-entitlements", () => ({ organizationHasEntitlement: vi.fn() }));
vi.mock("@/lib/assistant/draft-session", () => ({ openDraftSession: mocks.openDraftSession }));
vi.mock("@/lib/control-plane/authoring", () => ({ ProjectOwnershipError: class extends Error {} }));
vi.mock("@/lib/semantic-draft/save", () => ({ saveWorkingDraft: mocks.saveWorkingDraft }));
vi.mock("@/lib/semantic-draft/draft/store", () => ({ loadOrCreateDraft: mocks.loadOrCreateDraft }));
vi.mock("@/lib/semantic-draft/publish/publish", () => ({ draftIdentityOf: () => "c".repeat(64) }));
vi.mock("@/lib/deployments/draft-resource", () => ({ loadDraftResource: mocks.loadDraftResource }));
vi.mock("@/lib/deployments/draft-review", () => ({ readDraftReview: mocks.readDraftReview }));
vi.mock("@/lib/projects/project-target", () => ({
  resolveProjectTarget: async () => ({
    status: "found",
    target: { project: { id: "project-id" } },
  }),
}));

import type { OperationDefinition } from "./define";
import { OperationError } from "./errors";
import { ClickHouseConnectionError } from "@/lib/clickhouse/test-connection";
import {
  SemanticDraftConflictError,
  SemanticDraftConnectionError,
  SemanticDraftNotFoundError,
  SemanticDraftReadOnlyError,
} from "@/lib/semantic-draft/draft/draft-errors";
import { draftsOpen, draftsReview, draftsSave } from "./drafts-publish";
import { runOperation } from "./run";

const draft = "00000000-0000-4000-8000-000000000009";
const run = (operation: unknown, raw: Record<string, unknown>) =>
  runOperation(
    operation as OperationDefinition,
    {
      userId: "user-id",
      organizationId: "org",
      organizationSlug: "acme",
      role: "member",
      via: "oauth",
    },
    raw,
    { requestId: "req_test", origin: "https://cloud.hypequery.com" },
  );
async function failure(promise: Promise<unknown>) {
  try {
    await promise;
    return null;
  } catch (error) {
    if (error instanceof OperationError) return { code: error.code, message: error.message };
    throw error;
  }
}

describe("drafts.save and drafts.review", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.loadOrCreateDraft.mockResolvedValue({ contract: { datasets: [{}] } });
  });

  it("saves the draft as it is when no identity is given, and returns the release to publish", async () => {
    mocks.saveWorkingDraft.mockResolvedValue({
      status: "saved",
      body: {
        draftId: draft,
        name: "Working draft",
        revision: 4,
        releaseIdentity: "d".repeat(64),
        stagingUrl: "https://cloud.hypequery.com/api/gateway/acme:analytics/draft/x",
      },
    });

    await expect(run(draftsSave, { project: "analytics", draft })).resolves.toMatchObject({
      releaseIdentity: "d".repeat(64),
    });
    expect(mocks.saveWorkingDraft).toHaveBeenCalledWith(
      expect.objectContaining({ draftId: draft, expectedDraftIdentity: "c".repeat(64) }),
    );
  });

  it("maps an archived draft by its outcome, not by its message", async () => {
    mocks.saveWorkingDraft.mockResolvedValue({
      status: "archived",
      message: "Archived, reworded.",
    });
    expect(await failure(run(draftsSave, { project: "analytics", draft }))).toMatchObject({
      code: "DRAFT_NOT_FOUND",
    });
    mocks.saveWorkingDraft.mockResolvedValue({
      status: "stale",
      message: "This draft is archived.",
    });
    expect(await failure(run(draftsSave, { project: "analytics", draft }))).toMatchObject({
      code: "STALE_REVISION",
    });
  });

  it("names the failing gates when the draft isn't ready", async () => {
    mocks.saveWorkingDraft.mockResolvedValue({
      status: "gates-failed",
      gates: [{ gate: "tenancy", ok: false, issues: [{ message: "orders needs a tenant key." }] }],
    });

    expect(await failure(run(draftsSave, { project: "analytics", draft }))).toEqual({
      code: "DRAFT_NOT_READY",
      message: "The draft doesn't pass its publish gates. tenancy: orders needs a tenant key.",
    });
  });

  // The gates catch ClickHouse's errors, so these saves return instead of throwing.
  it.each([
    ["CONNECTION_AUTH_FAILED", { accessDenied: true }, "ClickHouse refused access: Bad password."],
    ["CONNECTION_UNREACHABLE", { unreachable: true }, "Could not reach ClickHouse."],
  ])("answers %s when only the connection stops the gates", async (code, flag, message) => {
    const execution = { gate: "execution", ok: false, issues: [{ path: "$", message }], ...flag };
    const save = () => failure(run(draftsSave, { project: "analytics", draft }));

    mocks.saveWorkingDraft.mockResolvedValue({
      status: "gates-failed",
      gates: [{ gate: "protocol", ok: true, issues: [] }, execution],
    });
    expect(await save()).toEqual({
      code,
      message: `The draft doesn't pass its publish gates. execution: ${message}`,
    });

    mocks.saveWorkingDraft.mockResolvedValue({
      status: "gates-failed",
      gates: [
        { gate: "copy", ok: false, issues: [{ path: "$", message: "Too long." }] },
        execution,
      ],
    });
    expect((await save())?.code).toBe("DRAFT_NOT_READY");
  });

  it("says held measures stop the save, with no gate failing", async () => {
    mocks.saveWorkingDraft.mockResolvedValue({
      status: "held",
      message: "Some measures are held pending independent verification.",
      held: [],
      gates: [{ gate: "protocol", ok: true, issues: [] }],
    });

    expect(await failure(run(draftsSave, { project: "analytics", draft }))).toEqual({
      code: "DRAFT_NOT_READY",
      message: "Some measures are held pending independent verification.",
    });
  });

  it("reviews only a draft of this project", async () => {
    mocks.loadDraftResource.mockResolvedValue({ target: { project: { id: "other-project" } } });
    expect((await failure(run(draftsReview, { project: "analytics", draft })))?.code).toBe(
      "DRAFT_NOT_FOUND",
    );

    mocks.loadDraftResource.mockResolvedValue({ target: { project: { id: "project-id" } } });
    mocks.readDraftReview.mockResolvedValue({ changes: [] });
    await expect(run(draftsReview, { project: "analytics", draft })).resolves.toEqual({
      review: { changes: [] },
    });
  });

  it.each([
    ["DRAFT_NOT_FOUND", new SemanticDraftNotFoundError()],
    ["DRAFT_READ_ONLY", new SemanticDraftReadOnlyError()],
    ["STALE_REVISION", new SemanticDraftConflictError()],
    ["CONNECTION_NOT_SAVED", new SemanticDraftConnectionError()],
    ["CONNECTION_AUTH_FAILED", new ClickHouseConnectionError("Refused.", undefined, "access")],
    ["CONNECTION_UNREACHABLE", new ClickHouseConnectionError("Timed out.")],
  ])("opening or saving a draft answers %s, and declares it", async (code, error) => {
    mocks.openDraftSession.mockRejectedValue(error);
    mocks.loadOrCreateDraft.mockRejectedValue(error);
    for (const operation of [draftsOpen, draftsSave]) {
      expect((await failure(run(operation, { project: "analytics", draft })))?.code).toBe(code);
      expect(operation.errors).toContain(code);
    }
  });
});
