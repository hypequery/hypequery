import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ resolveProjectTarget: vi.fn() }));

vi.mock("@/lib/billing/organization-entitlements", () => ({ organizationHasEntitlement: vi.fn() }));
vi.mock("@/lib/projects/project-target", () => ({
  resolveProjectTarget: mocks.resolveProjectTarget,
}));
vi.mock("@/lib/control-plane/active-contract", () => ({}));
vi.mock("@/lib/mcp/target-executor", () => ({}));
vi.mock("@/lib/operations/registry", () => ({ OPERATIONS: [] }));

import { createConnectorExecutor } from "@/lib/connector/executor";
import { CONNECTOR_SCOPES, type ConnectorScope } from "@/lib/connector/tools";
import type { OperationActor } from "./define";
import { feedbackCreate, feedbackRecorder } from "./feedback";
import { runOperation } from "./run";

const actor: OperationActor = {
  userId: "user-id",
  organizationId: "organization-id",
  organizationSlug: "acme",
  role: "analyst",
  via: "oauth",
};

function project(id: string, slug: string) {
  return { status: "found", target: { project: { id, slug } } };
}

function connector(scopes: readonly ConnectorScope[], who: OperationActor = actor) {
  return createConnectorExecutor({
    request: new Request("https://cloud.hypequery.com/mcp", {
      method: "POST",
      headers: { "user-agent": "claude-ai/1.0" },
    }),
    actor: who,
    scopes,
    signal: new AbortController().signal,
    operations: [feedbackCreate] as never,
    drafts: { tools: [], run: vi.fn() },
  });
}

const record = vi.spyOn(feedbackRecorder, "record");

beforeEach(() => {
  record.mockReset();
  record.mockResolvedValue({ ok: true, id: "feedback-id" });
  mocks.resolveProjectTarget.mockReset();
});

describe("hypequery_feedback on the member connector", () => {
  it.each(CONNECTOR_SCOPES.map((scope) => [scope]))(
    "is offered under %s alone, even to an Analyst",
    async (scope) => {
      const listed = await connector([scope]).listTools();
      const feedback = listed.tools.find((tool) => tool.name === "hypequery_feedback");
      expect(feedback?.annotations).toMatchObject({
        readOnlyHint: false,
        // Every write is marked, so Claude asks before sending one.
        destructiveHint: true,
      });
    },
  );

  it("records the report as the member, from the connector", async () => {
    mocks.resolveProjectTarget.mockResolvedValue(project("project-id", "analytics"));
    const result = await connector(["data:read"]).callTool("hypequery_feedback", {
      kind: "confusing",
      summary: "query_dataset's grain hint didn't say which grains exist",
      project: "analytics",
    });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toEqual({ id: "feedback-id", received: true });
    expect(mocks.resolveProjectTarget).toHaveBeenCalledWith("organization-id", "analytics");
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        reporter: {
          kind: "member",
          userId: "user-id",
          organizationId: "organization-id",
          projectId: "project-id",
        },
        surface: "connector",
        userAgent: "claude-ai/1.0",
      }),
    );
  });

  it("refuses a tenant or organisation in the arguments", async () => {
    const result = await connector(["data:read"]).callTool("hypequery_feedback", {
      kind: "bug",
      summary: "x",
      tenant: "globex",
    });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({ error: { code: "INVALID_INPUT" } });
    expect(record).not.toHaveBeenCalled();
  });

  it("answers RATE_LIMITED, retryable, when the reporter is over the limit", async () => {
    record.mockResolvedValue({ ok: false, reason: "rate-limited", retryAfterSeconds: 120 });
    const result = await connector(["data:read"]).callTool("hypequery_feedback", {
      kind: "bug",
      summary: "x",
    });
    expect(result.structuredContent).toMatchObject({
      error: { code: "RATE_LIMITED", retryable: true },
    });
  });
});

describe("feedback.create on /v1", () => {
  const options = {
    requestId: "req_1",
    origin: "https://cloud.hypequery.com",
    channel: { surface: "v1" as const, userAgent: "hypequery-cli/0.40" },
  };

  it("lets a project-limited token report, on its own project only", async () => {
    const limited: OperationActor = {
      ...actor,
      role: "member",
      via: "management-token",
      managementToken: { id: "token", capabilities: null, projectId: "project-a" },
    };
    await runOperation(feedbackCreate as never, limited, { kind: "bug", summary: "x" }, options);
    expect(record).toHaveBeenLastCalledWith(
      expect.objectContaining({
        reporter: expect.objectContaining({ projectId: "project-a" }),
        surface: "v1",
      }),
    );

    mocks.resolveProjectTarget.mockResolvedValue(project("project-b", "other"));
    await expect(
      runOperation(
        feedbackCreate as never,
        limited,
        { kind: "bug", summary: "x", project: "other" },
        options,
      ),
    ).rejects.toMatchObject({ code: "PROJECT_NOT_FOUND" });
  });

  it("refuses a project outside the organisation", async () => {
    mocks.resolveProjectTarget.mockResolvedValue({ status: "not-found" });
    await expect(
      runOperation(
        feedbackCreate as never,
        actor,
        { kind: "bug", summary: "x", project: "elsewhere" },
        options,
      ),
    ).rejects.toMatchObject({ code: "PROJECT_NOT_FOUND" });
    expect(record).not.toHaveBeenCalled();
  });

  it("refuses a token whose cap leaves feedback out", async () => {
    await expect(
      runOperation(
        feedbackCreate as never,
        {
          ...actor,
          via: "management-token",
          managementToken: { id: "t", capabilities: ["workspace:view"], projectId: null },
        },
        { kind: "bug", summary: "x" },
        options,
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
