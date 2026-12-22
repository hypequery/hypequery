import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  controlPlane: vi.fn(),
  live: vi.fn(),
}));

vi.mock("@/lib/control-plane", () => ({
  handleDeploymentControlPlaneRequest: mocks.controlPlane,
}));
vi.mock("@/lib/control-plane/live-source", () => ({
  handleLiveDeploymentRequest: mocks.live,
}));

import { GET, PUT } from "./route";

const origin = "https://cloud.example.test";

describe("/v1/deployments/[...path]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.live.mockResolvedValue(null);
    mocks.controlPlane.mockResolvedValue(Response.json({ ok: true }));
  });

  it.each([
    ["GET", "state"],
    ["PUT", "activation"],
  ] as const)(
    "answers %s on a non-production environment's %s with 410",
    async (method, action) => {
      const handler = method === "GET" ? GET : PUT;
      const response = await handler(
        new Request(`${origin}/v1/deployments/targets/analytics/staging/${action}`, {
          method,
          ...(method === "PUT" ? { body: "{}" } : {}),
        }),
      );

      expect(response.status).toBe(410);
      expect(await response.json()).toEqual({
        error: {
          code: "HQ_CONTROL_PROJECTS_ONLY",
          message:
            "hypequery has projects only. Upgrade @hypequery/cli and run `hypequery login` again.",
        },
      });
      expect(mocks.live).not.toHaveBeenCalled();
      expect(mocks.controlPlane).not.toHaveBeenCalled();
    },
  );

  it.each(["", "production/"])(
    "hands /targets/{project}/%sactivation to Core at the internal target path",
    async (segment) => {
      await PUT(
        new Request(`${origin}/v1/deployments/targets/analytics/${segment}activation`, {
          method: "PUT",
          body: "{}",
        }),
      );

      const core = mocks.controlPlane.mock.calls[0]?.[0] as Request;
      expect(core.url).toBe(`${origin}/v1/deployments/targets/analytics/production/activation`);
    },
  );

  it("still answers 404 for unknown paths", async () => {
    const response = await GET(new Request(`${origin}/v1/deployments/targets/analytics/unknown`));
    expect(response.status).toBe(404);
    expect(mocks.controlPlane).not.toHaveBeenCalled();
  });
});
