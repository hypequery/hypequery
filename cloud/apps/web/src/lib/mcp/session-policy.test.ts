import { handleMcpGatewayRequest } from "./gateway";
import { createFixtureToolExecutor } from "./fixture-executor";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { McpPrincipalContext } from "./authorization";

const mocks = vi.hoisted(() => ({
  openMcpSession: vi.fn(),
  readMcpSession: vi.fn(),
  recordListedGeneration: vi.fn(),
}));

vi.mock("./sessions", () => ({
  openMcpSession: mocks.openMcpSession,
  readMcpSession: mocks.readMcpSession,
  recordListedGeneration: mocks.recordListedGeneration,
}));

import { createMcpSessionPolicy, MCP_SESSION_HEADER } from "./session-policy";

const REVISION = "a".repeat(64);

function principal(): McpPrincipalContext {
  return {
    principal: { subject: "cred-1", roles: [], scopes: ["mcp:invoke"] },
    projectId: "env-1",
    actor: { kind: "credential", credentialId: "cred-1" },
  };
}

function policy(headers: Record<string, string> = {}, activationRevision = REVISION) {
  return createMcpSessionPolicy({
    request: new Request("https://cloud.example.com/mcp", { method: "POST", headers }),
    principal: principal(),
    activationRevision,
  });
}

const initialize = { jsonrpc: "2.0" as const, id: 1, method: "initialize" };
const listTools = { jsonrpc: "2.0" as const, id: 2, method: "tools/list" };
const callTool = { jsonrpc: "2.0" as const, id: 3, method: "tools/call" };

describe("MCP session policy", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.openMcpSession.mockResolvedValue({
      id: "session-1",
      projectId: "env-1",
      listedActivationRevision: null,
    });
    mocks.readMcpSession.mockResolvedValue({
      ok: true,
      session: { id: "session-1", projectId: "env-1", listedActivationRevision: REVISION },
    });
  });

  it("opens a session on initialize and returns its id", async () => {
    const sessions = policy();
    const headers = new Headers();

    expect(await sessions.inspect(initialize)).toBeUndefined();
    await sessions.decorate(initialize, headers);

    expect(headers.get(MCP_SESSION_HEADER)).toBe("session-1");
  });

  it("requires a session id on anything after initialize", async () => {
    const refusal = await policy().inspect(listTools);

    expect(refusal?.status).toBe(400);
  });

  it("lets a notification through without one", async () => {
    // It carries no id to answer, and some clients send it before adopting the
    // session header.
    const refusal = await policy().inspect({
      jsonrpc: "2.0",
      method: "notifications/initialized",
    });

    expect(refusal).toBeUndefined();
  });

  it("answers an unusable session id as not found", async () => {
    mocks.readMcpSession.mockResolvedValue({ ok: false, reason: "unknown" });

    const refusal = await policy({ [MCP_SESSION_HEADER]: "someone-elses" }).inspect(listTools);

    // Unknown, expired, and another caller's are one answer, so a caller
    // cannot probe for live session ids.
    expect(refusal?.status).toBe(404);
  });

  it("records the generation a client was handed, after it was handed over", async () => {
    const sessions = policy({ [MCP_SESSION_HEADER]: "session-1" });

    await sessions.inspect(listTools);
    expect(mocks.recordListedGeneration).not.toHaveBeenCalled();

    await sessions.decorate(listTools, new Headers());
    expect(mocks.recordListedGeneration).toHaveBeenCalledWith("session-1", REVISION);
  });

  it("refuses a call whose session listed a different generation", async () => {
    mocks.readMcpSession.mockResolvedValue({
      ok: true,
      session: {
        id: "session-1",
        projectId: "env-1",
        listedActivationRevision: "b".repeat(64),
      },
    });

    const refusal = await policy({ [MCP_SESSION_HEADER]: "session-1" }).inspect(callTool);

    expect(refusal?.status).toBe(409);
    expect((await refusal!.json()).error.code).toBe(-32001);
  });

  it("allows a call whose session listed the active generation", async () => {
    const refusal = await policy({ [MCP_SESSION_HEADER]: "session-1" }).inspect(callTool);

    expect(refusal).toBeUndefined();
  });

  it("allows a call from a session that has not listed yet", async () => {
    // Nothing to be stale against. The call is validated against the current
    // contract like any other.
    mocks.readMcpSession.mockResolvedValue({
      ok: true,
      session: { id: "session-1", projectId: "env-1", listedActivationRevision: null },
    });

    expect(await policy({ [MCP_SESSION_HEADER]: "session-1" }).inspect(callTool)).toBeUndefined();
  });

  it("does not pin a listing that produced nothing", async () => {
    // No active release means no generation to record, so a later deploy does
    // not read as a change this client already saw.
    // Built directly: the helper defaults a revision, and the point here is
    // that there isn't one.
    const sessions = createMcpSessionPolicy({
      request: new Request("https://cloud.example.com/mcp", {
        method: "POST",
        headers: { [MCP_SESSION_HEADER]: "session-1" },
      }),
      principal: principal(),
      activationRevision: undefined,
    });

    await sessions.inspect(listTools);
    await sessions.decorate(listTools, new Headers());

    expect(mocks.recordListedGeneration).not.toHaveBeenCalled();
  });

  it("issues a fresh session to a client that re-initializes", async () => {
    const sessions = policy({ [MCP_SESSION_HEADER]: "stale-session" });

    expect(await sessions.inspect(initialize)).toBeUndefined();
    expect(mocks.openMcpSession).not.toHaveBeenCalled();
    await sessions.decorate(initialize, new Headers());
    expect(mocks.openMcpSession).toHaveBeenCalled();
    expect(mocks.readMcpSession).not.toHaveBeenCalled();
  });
});

// Exercise SDK response handling as well as the policy: JSON-RPC failures do
// not necessarily have an unsuccessful HTTP status.
describe("session commits through the real MCP gateway", () => {
  async function exchange(method: string, params: unknown, revision = REVISION) {
    const request = new Request("https://cloud.example.com/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        [MCP_SESSION_HEADER]: "session-1",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    const sessions = createMcpSessionPolicy({
      request,
      principal: principal(),
      activationRevision: revision,
    });
    return handleMcpGatewayRequest(request, {
      createExecutor: () => createFixtureToolExecutor(),
      inspect: sessions.inspect,
      decorate: sessions.decorate,
    });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.openMcpSession.mockResolvedValue({ id: "new-session" });
    mocks.readMcpSession.mockResolvedValue({
      ok: true,
      session: { id: "session-1", projectId: "env-1", listedActivationRevision: REVISION },
    });
    mocks.recordListedGeneration.mockImplementation(async (_id, revision) => {
      mocks.readMcpSession.mockResolvedValue({
        ok: true,
        session: { id: "session-1", projectId: "env-1", listedActivationRevision: revision },
      });
    });
  });

  it("does not create or advertise a session for failed initialization", async () => {
    const response = await exchange("initialize", {});
    expect((await response.json()).error).toBeDefined();
    expect(response.headers.get(MCP_SESSION_HEADER)).toBeNull();
    expect(mocks.openMcpSession).not.toHaveBeenCalled();
  });

  it("creates and advertises a session after successful initialization", async () => {
    const response = await exchange("initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "session-test", version: "1.0.0" },
    });
    expect((await response.json()).result).toBeDefined();
    expect(response.headers.get(MCP_SESSION_HEADER)).toBe("new-session");
    expect(mocks.openMcpSession).toHaveBeenCalledTimes(1);
  });

  it("keeps stale calls blocked after an HTTP 200 tools/list error until a successful list", async () => {
    const next = "b".repeat(64);
    const failed = await exchange("tools/list", { cursor: 123 }, next);
    expect(failed.status).toBe(200);
    expect((await failed.json()).error).toBeDefined();
    expect(mocks.recordListedGeneration).not.toHaveBeenCalled();

    const stale = await exchange("tools/call", { name: "list_datasets" }, next);
    expect(stale.status).toBe(409);

    const listed = await exchange("tools/list", {}, next);
    expect((await listed.json()).result.tools).toBeDefined();
    expect(mocks.recordListedGeneration).toHaveBeenCalledWith("session-1", next);

    const current = await exchange("tools/call", { name: "list_datasets" }, next);
    expect(current.status).toBe(200);
  });
});
