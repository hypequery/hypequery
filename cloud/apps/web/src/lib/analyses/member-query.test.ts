import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProtocolDeploymentContract } from "@hypequery/protocol";

const mocks = vi.hoisted(() => ({ handleMemberExecuteRequest: vi.fn() }));
vi.mock("@/lib/gateway/execute-handler", () => ({
  handleMemberExecuteRequest: mocks.handleMemberExecuteRequest,
}));

import { memberQueryableDatasets, memberRunQuery } from "./member-query";

const endpoint = (path: string, tenant: "required" | "not-required" = "not-required") => ({
  path,
  access: { kind: "authenticated", roles: [], scopes: [] },
  tenant:
    tenant === "required"
      ? { kind: "required", mode: "auto-inject", column: "org_id" }
      : { kind: "not-required" },
});
const deployment = {
  datasets: [
    { name: "orders", tenant: { kind: "not-required" }, endpoint: endpoint("/api/orders/query") },
    {
      name: "accounts",
      tenant: { kind: "not-required" },
      endpoint: endpoint("/api/accounts/query", "required"),
    },
    { name: "hidden", tenant: { kind: "not-required" } },
  ],
} as unknown as ProtocolDeploymentContract;
const active = { deployment, activationRevision: "r1", releaseIdentity: "id" };
const target = { project: "acme:analytics", environment: "production" };
const member = { userId: "member-1" };

function run() {
  const request = new Request("https://cloud.hypequery.com/api/semantic-draft/chat", {
    method: "POST",
    headers: { cookie: "session=member", traceparent: "00-abc-def-01" },
  });
  const readActive = vi.fn(async () => active);
  return { readActive, runQuery: memberRunQuery({ request, member, target, readActive }) };
}

describe("member queries on Production", () => {
  beforeEach(() => vi.resetAllMocks());

  it("lists exposed datasets, with tenant-scoped ones only across customers (decision 0022)", () => {
    expect(memberQueryableDatasets(deployment, false)).toEqual(["orders"]);
    expect(memberQueryableDatasets(deployment, true)).toEqual(["orders", "accounts"]);
  });

  it("runs through the gateway's member path as the authenticated member, without the cookie", async () => {
    mocks.handleMemberExecuteRequest.mockResolvedValue(Response.json({ data: [{ revenue: 3 }] }));
    const { runQuery, readActive } = run();
    expect(await runQuery("orders", { measures: ["revenue"] })).toEqual({
      ok: true,
      rows: [{ revenue: 3 }],
    });
    const [forwarded, path, context, as] = mocks.handleMemberExecuteRequest.mock.calls[0]!;
    expect(as).toEqual({ userId: "member-1" });
    expect(forwarded.url).toBe("https://cloud.hypequery.com/api/orders/query");
    expect(forwarded.headers.get("cookie")).toBeNull();
    expect(forwarded.headers.get("x-hypequery-tenant-id")).toBeNull();
    expect(forwarded.headers.get("traceparent")).toBe("00-abc-def-01");
    expect(await forwarded.json()).toEqual({ measures: ["revenue"] });
    expect(path).toEqual(["api", "orders", "query"]);
    expect(context.target).toEqual(target);
    expect(await context.readSnapshot()).toBe(active);
    // The live contract is read once per turn.
    await runQuery("orders", { measures: ["revenue"] });
    expect(readActive).toHaveBeenCalledOnce();
  });

  // Dashboard tiles ask for a longer deadline; chat leaves it unset.
  it("forwards a background deadline only when its caller sets one", async () => {
    mocks.handleMemberExecuteRequest.mockResolvedValue(Response.json({ data: [] }));
    const request = new Request("https://cloud.example/api/dashboards/d/tiles/t");
    const readActive = vi.fn(async () => active);
    await memberRunQuery({ request, member, target, readActive, timeoutMs: 120_000 })("orders", {
      measures: ["revenue"],
    });
    await run().runQuery("orders", { measures: ["revenue"] });
    expect(mocks.handleMemberExecuteRequest.mock.calls[0]![2]).toMatchObject({
      timeoutMs: 120_000,
    });
    expect(mocks.handleMemberExecuteRequest.mock.calls[1]![2]).not.toHaveProperty("timeoutMs");
  });

  it("pins an authorized saved draft and forwards its id through the same member path", async () => {
    mocks.handleMemberExecuteRequest.mockResolvedValue(Response.json({ data: [{ revenue: 3 }] }));
    const request = new Request("https://cloud.example/anchor", {
      headers: { cookie: "session=member", "x-hypequery-tenant-id": "acme" },
    });
    const runQuery = memberRunQuery({
      request,
      member,
      target,
      draftId: "draft-id",
      readActive: async () => active,
    });
    expect(await runQuery("orders", { measures: ["revenue"] })).toMatchObject({ ok: true });
    const [forwarded, , context, as] = mocks.handleMemberExecuteRequest.mock.calls[0]!;
    expect(as).toEqual(member);
    expect(forwarded.headers.get("authorization")).toBeNull();
    expect(forwarded.headers.get("cookie")).toBeNull();
    expect(forwarded.headers.get("x-hypequery-tenant-id")).toBeNull();
    expect(context.draftId).toBe("draft-id");
    expect(await context.readSnapshot()).toBe(active);
  });

  it("refuses unknown and unexposed datasets without calling the gateway", async () => {
    const { runQuery } = run();
    expect(await runQuery("hidden", {})).toMatchObject({ ok: false, status: 404 });
    expect(await runQuery("missing", {})).toMatchObject({ ok: false, status: 404 });
    expect(mocks.handleMemberExecuteRequest).not.toHaveBeenCalled();
  });

  it("reads a tenant-scoped dataset across every customer, and only that one (decision 0022)", async () => {
    mocks.handleMemberExecuteRequest.mockResolvedValue(Response.json({ data: [] }));
    const { runQuery } = run();
    await runQuery("accounts", {});
    await runQuery("orders", {});
    const [accounts, orders] = mocks.handleMemberExecuteRequest.mock.calls;
    // The gateway decides whether this member may; the request never names a tenant.
    expect(accounts![4]).toEqual({ customers: "all" });
    expect(accounts![0].headers.get("x-hypequery-tenant-id")).toBeNull();
    expect(orders![4]).toEqual({});
  });

  it("passes the gateway's refusal on", async () => {
    mocks.handleMemberExecuteRequest.mockResolvedValue(
      Response.json({ error: { message: "Your role cannot read orders." } }, { status: 403 }),
    );
    expect(await run().runQuery("orders", {})).toEqual({
      ok: false,
      status: 403,
      message: "Your role cannot read orders.",
    });
  });
});
