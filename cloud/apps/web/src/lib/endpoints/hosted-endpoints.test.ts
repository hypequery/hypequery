import { describe, expect, it } from "vitest";
import { createHostedEndpoints } from "./hosted-endpoints";
import { parseProtocolIdentifier, type ProtocolDeploymentContract } from "@hypequery/protocol";

const target = { project: "acme:analytics", environment: "production" };

function deployment() {
  return {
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
      // Declared without an endpoint: not served over REST, so not listed.
      { name: "internal", dimensions: [], measures: [], filters: [] },
    ],
  } as never;
}

describe("hosted endpoints", () => {
  it.each(["/mcp", "/.well-known/oauth-protected-resource/mcp"])(
    "preserves REST paths using compatibility URLs when a dataset publishes at %s",
    (reservedPath) => {
      const contract = deployment() as ProtocolDeploymentContract;
      const orders = contract.datasets[0]!;
      const endpoints = createHostedEndpoints({
        origin: "https://cloud.example",
        endpointSlug: "orders-123",
        target,
        deployment: {
          ...contract,
          datasets: [
            { ...orders, endpoint: { ...orders.endpoint!, path: reservedPath } },
            { ...orders, name: parseProtocolIdentifier("other") },
          ],
        },
      });
      const baseUrl = "https://cloud.example/api/gateway/acme%3Aanalytics/execute";
      expect(endpoints.rest.baseUrl).toBe(baseUrl);
      expect(endpoints.rest.datasets.map((dataset) => dataset.url)).toEqual([
        `${baseUrl}${reservedPath}`,
        `${baseUrl}/api/analytics/datasets/orders/query`,
      ]);
      expect(endpoints.mcp.url).toBe("https://orders-123.hypequery.app/mcp");
    },
  );

  it("keeps paths below /mcp on the customer host", () => {
    const contract = deployment() as ProtocolDeploymentContract;
    const orders = contract.datasets[0]!;
    const endpoints = createHostedEndpoints({
      origin: "https://cloud.example",
      endpointSlug: "orders-123",
      target,
      deployment: {
        ...contract,
        datasets: [{ ...orders, endpoint: { ...orders.endpoint!, path: "/mcp/orders" } }],
      },
    });
    expect(endpoints.rest.baseUrl).toBe("https://orders-123.hypequery.app");
    expect(endpoints.rest.datasets[0]!.url).toBe("https://orders-123.hypequery.app/mcp/orders");
  });

  it("lists where the active release is served, from the request's origin", () => {
    expect(
      createHostedEndpoints({
        origin: "https://cloud.example/v1/deployments/ignored",
        endpointSlug: "orders-123",
        target,
        deployment: deployment(),
        appOrigin: undefined,
      }),
    ).toEqual({
      kind: "hypequery-hosted-endpoints",
      version: 1,
      target,
      active: true,
      rest: {
        baseUrl: "https://orders-123.hypequery.app",
        datasets: [
          {
            name: "orders",
            method: "POST",
            url: "https://orders-123.hypequery.app/api/analytics/datasets/orders/query",
          },
        ],
      },
      mcp: { url: "https://orders-123.hypequery.app/mcp" },
      mcpServers: {
        member: expect.objectContaining({ url: "https://cloud.example/mcp" }),
        project: expect.objectContaining({
          url: "https://cloud.example/api/gateway/acme%3Aanalytics/mcp",
        }),
        customers: expect.objectContaining({ url: "https://orders-123.hypequery.app/mcp" }),
      },
      registry: { url: "https://cloud.example/api/gateway/acme%3Aanalytics/registry" },
      clientContract: {
        url: "https://cloud.example/v1/deployments/targets/acme%3Aanalytics/client-contract",
      },
    });
  });

  it("still gives the target's URLs before anything is live", () => {
    const endpoints = createHostedEndpoints({
      origin: "https://cloud.example",
      endpointSlug: "orders-123",
      target,
    });

    expect(endpoints.active).toBe(false);
    expect(endpoints.rest.datasets).toEqual([]);
    expect(endpoints.mcp.url).toMatch(/\/mcp$/);
  });

  it("leads members to the hypequery app's own host once it has one", () => {
    const endpoints = createHostedEndpoints({
      origin: "https://cloud.example",
      endpointSlug: "orders-123",
      target,
      appOrigin: "https://mcp.example",
    });
    expect(endpoints.mcpServers.member.url).toBe("https://mcp.example/mcp");
  });
});
