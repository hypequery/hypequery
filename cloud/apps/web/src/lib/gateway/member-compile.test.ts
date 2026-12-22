import { describe, expect, it, vi } from "vitest";

vi.mock("@/auth", () => ({ auth: { api: { getSession: vi.fn() } } }));
vi.mock("@/db", () => ({ db: {} }));
vi.mock("@/lib/gateway-credentials/store", () => ({ authenticateGatewayCredential: vi.fn() }));

import { compileMemberQuery } from "./member-compile";

const TARGET = { project: "acme", environment: "production" };
const REVISION = "a".repeat(64);
const dataset = (name: string, tenant = false) => ({
  name,
  endpoint: { path: `/${name}`, tenant: { kind: tenant ? "required" : "not-required" } },
  tenant: tenant ? { kind: "required", field: "account_id" } : { kind: "not-required" },
  dimensions: [],
  measures: [{ name: "revenue" }],
  filters: [],
  relationships: [],
});
const snapshot = {
  activationRevision: REVISION,
  deployment: { datasets: [dataset("orders"), dataset("accounts", true)] },
};

function setup(role: string) {
  const compile = vi.fn(async () => ({
    ok: true as const,
    compilation: {
      sql: "SELECT 1",
      parameters: [],
      activationRevision: REVISION,
      preflight: [],
    },
  }));
  const dependencies = {
    resolveAccess: vi.fn(async () => ({ projectId: "project-1", organizationId: "org-1", role })),
    readSnapshot: vi.fn(async () => snapshot as never),
    compile,
  };
  const run = (name: string, query: unknown = { measures: ["revenue"] }) =>
    compileMemberQuery(
      { member: { userId: "user-1" }, target: TARGET, dataset: name, query },
      dependencies,
    );
  return { compile, run };
}

describe("compiling a member's query", () => {
  it("sends the member path's envelope to the executor's compile route", async () => {
    const { compile, run } = setup("member");
    await expect(run("orders")).resolves.toMatchObject({ ok: true });
    const [[{ request }]] = compile.mock.calls as unknown as [
      [{ request: Record<string, unknown> }],
    ];
    expect(request).toMatchObject({
      target: { projectId: "project-1" },
      activationRevision: REVISION,
      principal: { subject: "user-1", roles: ["member"], scopes: [] },
      operation: { kind: "dataset", dataset: "orders", measures: ["revenue"] },
    });
    expect(request).not.toHaveProperty("customers");
  });

  it("reads a tenant-scoped dataset across customers, as the member path does", async () => {
    const { compile, run } = setup("owner");
    await run("accounts");
    expect(compile.mock.calls[0]).toMatchObject([
      { request: { customers: "all", caller: "member" } },
    ]);
  });

  it("refuses a role that may not see SQL, on its live role", async () => {
    const { compile, run } = setup("analyst");
    await expect(run("orders")).resolves.toMatchObject({ ok: false, status: 403 });
    expect(compile).not.toHaveBeenCalled();
  });

  it("refuses a dataset Production doesn't publish and a body naming another", async () => {
    const { compile, run } = setup("admin");
    await expect(run("missing")).resolves.toMatchObject({ ok: false, status: 404 });
    await expect(run("orders", { dataset: "accounts" })).resolves.toMatchObject({
      ok: false,
      status: 400,
    });
    expect(compile).not.toHaveBeenCalled();
  });
});
