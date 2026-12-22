import { createHash } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticate: vi.fn(),
  access: vi.fn(),
  current: vi.fn(),
  activation: vi.fn(),
  release: vi.fn(),
  activeContract: vi.fn(),
  endpointSlug: vi.fn(),
}));

vi.mock("./access", () => ({
  cloudDeploymentAuthenticator: { authenticate: mocks.authenticate },
  resolveDeploymentTargetAccess: mocks.access,
}));
vi.mock("./postgres", () => ({
  readReleaseSource: async () => "code",
  postgresDeploymentActivationRegistry: { current: mocks.current },
  readVerifiedStoredDeploymentRelease: mocks.release,
}));

vi.mock("./activation-state", () => ({ readActivationState: mocks.activation }));
vi.mock("./active-contract", () => ({ readActiveDeploymentContract: mocks.activeContract }));
vi.mock("../endpoints/customer-target", () => ({ endpointSlugForTarget: mocks.endpointSlug }));

import { dataset, dimension, measure, publishToCloud } from "@hypequery/datasets";
import { decodeProtocolClientContract } from "@hypequery/protocol";
import { handleLiveDeploymentRequest } from "./live-source";

const deployment = publishToCloud({
  access: { roles: [], scopes: [] },
  datasets: {
    orders: dataset("orders", {
      source: "orders",
      dimensions: { country: dimension.string(), amount: dimension.number() },
      measures: { revenue: measure.sum("amount") },
    }),
  },
});

const releaseIdentity = "a".repeat(64);
const revision = "b".repeat(64);
const bytes = Buffer.from("export const answer = 42;\n");
const sha256 = createHash("sha256").update(bytes).digest("hex");

function request(resource: "state" | "source" | "endpoints" | "client-contract") {
  return new Request(`https://cloud.example.test/v1/deployments/targets/analytics/${resource}`, {
    headers: { authorization: "Bearer hqdp_v1_test" },
  });
}

function storedRelease(source = true) {
  return {
    projectId: "project-id",
    bundle: {
      manifest: {
        ...(source
          ? {
              source: {
                root: "source",
                entrypoint: "analytics/api.ts",
                files: [
                  {
                    path: "analytics/api.ts",
                    sha256,
                    byteLength: bytes.byteLength,
                  },
                ],
              },
            }
          : {}),
      },
      files: source
        ? [
            {
              path: "source/analytics/api.ts",
              sha256,
              byteLength: bytes.byteLength,
              contentsBase64: bytes.toString("base64"),
            },
          ]
        : [],
    },
  };
}

describe("live deployment source", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authenticate.mockResolvedValue({
      kind: "credential",
      scope: "deploy:submit deploy:read-source",
    });
    mocks.access.mockResolvedValue({ projectId: "project-id" });
    mocks.current.mockResolvedValue({
      revision,
      releaseIdentity,
      activatedAt: "2026-08-01T10:00:00.000Z",
    });
    mocks.activation.mockResolvedValue({ releaseIdentity, restored: false });
    mocks.release.mockResolvedValue(storedRelease());
    mocks.endpointSlug.mockResolvedValue("orders-123");
  });

  it("returns versioned live state to a deploy credential", async () => {
    mocks.authenticate.mockResolvedValue({
      kind: "credential",
      scope: "deploy:submit",
    });

    const response = await handleLiveDeploymentRequest(request("state"));

    expect(response?.status).toBe(200);
    await expect(response?.json()).resolves.toMatchObject({
      kind: "hypequery-live-deployment",
      version: 1,
      active: { revision, releaseIdentity, restored: false, authoredIn: "code", hasSource: true },
    });
  });

  it("advertises what a deploy may use, with and without a live release (RFC 0030)", async () => {
    mocks.authenticate.mockResolvedValue({ kind: "credential", scope: "deploy:submit" });
    const accepts = {
      deploymentContract: [2, 3],
      semanticInvocation: [1, 2],
      bundle: [1, 2],
    };
    const live = await handleLiveDeploymentRequest(request("state"));
    await expect(live?.json()).resolves.toMatchObject({ accepts });

    mocks.current.mockResolvedValue(undefined);
    const empty = await handleLiveDeploymentRequest(request("state"));
    expect(empty?.status).toBe(200);
    const body = await empty?.json();
    expect(body).toMatchObject({
      kind: "hypequery-live-deployment",
      version: 1,
      active: null,
      accepts,
    });
    for (const list of Object.values(body.accepts as Record<string, number[]>)) {
      expect(list.length).toBeGreaterThan(0);
      expect([...new Set(list)].sort((a, b) => a - b)).toEqual(list);
    }
  });

  it("returns verified source bytes to a source-read credential", async () => {
    const response = await handleLiveDeploymentRequest(request("source"));

    expect(response?.status).toBe(200);
    await expect(response?.json()).resolves.toMatchObject({
      active: {
        source: {
          entrypoint: "analytics/api.ts",
          files: [
            {
              path: "analytics/api.ts",
              sha256,
              byteLength: bytes.byteLength,
              contentsBase64: bytes.toString("base64"),
            },
          ],
        },
      },
    });
  });

  it("reports a restore from the live activation", async () => {
    mocks.activation.mockResolvedValue({ releaseIdentity, restored: true });

    const response = await handleLiveDeploymentRequest(request("state"));

    await expect(response?.json()).resolves.toMatchObject({
      active: { restored: true },
    });
    expect(mocks.activation).toHaveBeenCalledWith("project-id", revision);
  });

  it("does not expose source to legacy deployment credentials", async () => {
    mocks.authenticate.mockResolvedValue({
      kind: "credential",
      scope: "deploy:submit",
    });

    const response = await handleLiveDeploymentRequest(request("source"));

    expect(response?.status).toBe(403);
    expect(mocks.release).not.toHaveBeenCalled();
  });

  it("reports when a live release predates source snapshots", async () => {
    mocks.release.mockResolvedValue(storedRelease(false));

    const response = await handleLiveDeploymentRequest(request("source"));

    expect(response?.status).toBe(409);
    await expect(response?.json()).resolves.toMatchObject({
      error: { code: "HQ_LIVE_SOURCE_UNAVAILABLE" },
    });
  });

  it("reports when the target has no live deployment", async () => {
    mocks.current.mockResolvedValue(undefined);

    const response = await handleLiveDeploymentRequest(request("source"));

    expect(response?.status).toBe(404);
  });

  it("tells a deploy credential where the target is served", async () => {
    mocks.activeContract.mockResolvedValue({
      deployment: {
        datasets: [
          {
            name: "orders",
            dimensions: [],
            measures: [],
            filters: [],
            endpoint: {
              path: "/api/analytics/datasets/orders/query",
              access: { kind: "public" },
              tenant: { kind: "not-required" },
            },
          },
        ],
      },
    });

    const response = await handleLiveDeploymentRequest(request("endpoints"));

    expect(response?.status).toBe(200);
    expect(response?.headers.get("cache-control")).toBe("no-store");
    await expect(response?.json()).resolves.toMatchObject({
      kind: "hypequery-hosted-endpoints",
      active: true,
      rest: {
        datasets: [
          {
            name: "orders",
            url: "https://orders-123.hypequery.app/api/analytics/datasets/orders/query",
          },
        ],
      },
      mcp: { url: "https://orders-123.hypequery.app/mcp" },
      clientContract: {
        url: "https://cloud.example.test/v1/deployments/targets/analytics/client-contract",
      },
    });
  });

  it("serves the live release's client contract to a deploy credential", async () => {
    mocks.activeContract.mockResolvedValue({ deployment });
    const response = await handleLiveDeploymentRequest(request("client-contract"));
    expect(response?.status).toBe(200);
    expect(response?.headers.get("cache-control")).toBe("no-store");
    const body = await response!.text();
    const contract = decodeProtocolClientContract(body);
    expect(response?.headers.get("etag")).toBe(`"${contract.contentHash}"`);
    expect(contract.endpoints.map((endpoint) => endpoint.path)).toEqual([
      "/api/analytics/datasets/orders/query",
    ]);
  });

  it("answers 404 for a client contract when nothing is live, and 403 to outsiders", async () => {
    mocks.activeContract.mockResolvedValue(null);
    expect((await handleLiveDeploymentRequest(request("client-contract")))?.status).toBe(404);
    mocks.access.mockResolvedValue(null);
    expect((await handleLiveDeploymentRequest(request("client-contract")))?.status).toBe(403);
  });

  it("refuses endpoints to a caller who cannot see the target", async () => {
    mocks.access.mockResolvedValue(null);

    const response = await handleLiveDeploymentRequest(request("endpoints"));

    expect(response?.status).toBe(403);
    expect(mocks.activeContract).not.toHaveBeenCalled();
  });

  it.each(["state", "source", "endpoints", "client-contract"] as const)(
    "serves /{project}/production/%s exactly like the project path",
    async (resource) => {
      mocks.activeContract.mockResolvedValue({ deployment });
      const project = await handleLiveDeploymentRequest(request(resource));
      const projectAccess = mocks.access.mock.calls.at(-1);
      const alias = await handleLiveDeploymentRequest(
        new Request(
          `https://cloud.example.test/v1/deployments/targets/analytics/production/${resource}`,
          { headers: { authorization: "Bearer hqdp_v1_test" } },
        ),
      );

      expect(alias?.status).toBe(200);
      expect(alias?.status).toBe(project?.status);
      expect(mocks.access.mock.calls.at(-1)).toEqual(projectAccess);
      expect(await alias?.text()).toBe(await project?.text());
    },
  );

  it("does not serve a path naming another environment", async () => {
    const response = await handleLiveDeploymentRequest(
      new Request("https://cloud.example.test/v1/deployments/targets/analytics/staging/state", {
        headers: { authorization: "Bearer hqdp_v1_test" },
      }),
    );
    expect(response).toBeNull();
    expect(mocks.authenticate).not.toHaveBeenCalled();
  });
});
