import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ find: vi.fn(), rollback: vi.fn() }));
vi.mock("@/lib/http/same-origin", () => ({ isSameOriginRequest: () => true }));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: async () => ({
    session: { user: { id: "u1" } },
    organization: { id: "o1" },
    membership: { role: "member" },
  }),
}));
vi.mock("@/lib/projects/provisioning", () => ({
  getDefaultDeploymentTarget: async () => ({ project: { id: "p1" }, target: {} }),
}));
vi.mock("@/lib/deployments/version-service", () => ({
  findProjectVersion: mocks.find,
  rollbackProjectVersion: mocks.rollback,
}));

import { limitsAgainst } from "@/lib/dataset-access/limits-against";
import { POST } from "./route";

const rollBack = () =>
  POST(
    new Request("https://x/api/deployments/versions/v1/rollback", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ expectedRevision: "a".repeat(64) }),
    }),
    { params: Promise.resolve({ version: "v1" }) },
  );

beforeEach(() => {
  mocks.find.mockReset().mockResolvedValue({ label: "v1" });
  mocks.rollback.mockReset().mockResolvedValue({ status: "activated", activation: {} });
});

it("rolls back for a Developer no limit is against", async () => {
  expect((await rollBack()).status).toBe(201);
});

it("refuses a Developer some datasets are closed to, naming none", async () => {
  vi.mocked(limitsAgainst).mockResolvedValueOnce([
    { id: "l1", name: "payroll", tables: [], known: [] },
  ]);
  const response = await rollBack();
  expect(response.status).toBe(403);
  expect(await response.text()).toMatch(/^(?!.*payroll).*can't publish or roll back/);
  expect(limitsAgainst).toHaveBeenCalledWith("p1", "u1");
  expect(mocks.rollback).not.toHaveBeenCalled();
});
