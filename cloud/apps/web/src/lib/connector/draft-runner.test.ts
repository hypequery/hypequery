import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  openDraftSession: vi.fn(),
  runTool: vi.fn(),
}));

vi.mock("@/lib/assistant/draft-session", () => ({
  openDraftSession: mocks.openDraftSession,
}));
vi.mock("@/lib/assistant/tools", async (original) => ({
  ...(await original<typeof import("@/lib/assistant/tools")>()),
  runTool: mocks.runTool,
}));

import { ClickHouseConnectionError } from "@/lib/clickhouse/test-connection";
import { SemanticDraftNotFoundError } from "@/lib/semantic-draft/draft/draft-errors";
import { connectorDraftTools } from "./draft-runner";
import { draftToolSpecs, isReadOnlyDraftTool } from "./draft-tools";

const input = {
  target: { project: { id: "project-id" } } as never,
  actor: {
    userId: "user-id",
    organizationId: "organization-id",
    organizationSlug: "acme",
    role: "owner",
    via: "oauth",
  } as const,
  requestId: "req_1",
};

/**
 * A client calls a tool marked `readOnlyHint` without asking the
 * member, so such a tool must open only what exists. The store's side of this
 * (no draft row, no claimed project) is in
 * `isolation/draft-working-copies.isolation.test.ts`.
 */
describe("connector draft runner", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.openDraftSession.mockResolvedValue({
      draft: { archived: false },
      mode: { kind: "draft" },
      context: {},
    });
    mocks.runTool.mockResolvedValue({ content: "ok", isError: false, events: [] });
  });

  it("opens the draft without creating it for every read-only tool, and only for those", async () => {
    const { tools, run } = connectorDraftTools();
    expect(tools.length).toBe(draftToolSpecs().length);
    for (const tool of tools) {
      mocks.openDraftSession.mockClear();
      await run({ ...input, name: tool.name, args: {} });
      const readOnly = tool.annotations!.readOnlyHint === true;
      expect(isReadOnlyDraftTool(tool.name), tool.name).toBe(readOnly);
      expect(mocks.openDraftSession, tool.name).toHaveBeenCalledWith(
        expect.objectContaining({ create: !readOnly, userId: "user-id" }),
      );
    }
    expect(tools.filter((tool) => tool.annotations!.readOnlyHint).map((tool) => tool.name)).toEqual(
      expect.arrayContaining(["get_draft", "diff_production", "suggest_fields", "check_gates"]),
    );
  });

  it("reports a draft that isn't open yet as not found, pointing at drafts_open", async () => {
    mocks.openDraftSession.mockRejectedValue(
      new SemanticDraftNotFoundError(
        "You have no working draft on this project yet. Open one with drafts_open first.",
      ),
    );
    const { run } = connectorDraftTools();
    await expect(run({ ...input, name: "get_draft", args: {} })).rejects.toMatchObject({
      code: "DRAFT_NOT_FOUND",
      message: expect.stringContaining("drafts_open"),
    });
    expect(mocks.runTool).not.toHaveBeenCalled();
  });

  it.each([
    ["access", "CONNECTION_AUTH_FAILED"],
    ["query", "CONNECTION_QUERY_FAILED"],
    ["connection", "CONNECTION_UNREACHABLE"],
  ] as const)("says why ClickHouse failed: %s is %s", async (kind, code) => {
    mocks.openDraftSession.mockRejectedValue(
      new ClickHouseConnectionError("Refused.", undefined, kind),
    );
    const { run } = connectorDraftTools();
    await expect(run({ ...input, name: "get_draft", args: {} })).rejects.toMatchObject({ code });
  });
});
