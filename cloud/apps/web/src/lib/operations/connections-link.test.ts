import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/billing/organization-entitlements", () => ({ organizationHasEntitlement: vi.fn() }));
vi.mock("@/lib/clickhouse/connection-links", () => ({
  createConnectionLink: async () => ({
    token: `hqcl_${"a".repeat(43)}`,
    expiresAt: new Date("2026-11-11T12:15:00.000Z"),
  }),
}));
vi.mock("@/lib/projects/project-target", () => ({
  resolveProjectTarget: async () => ({
    status: "found",
    target: { project: { id: "project-id" } },
  }),
}));

import { connectorTools } from "@/lib/connector/tools";
import { connectionsLink } from "./connections";
import type { OperationActor, OperationDefinition } from "./define";
import { OPERATIONS } from "./registry";
import { runOperation } from "./run";

describe("connections.link", () => {
  it("returns a one-time dashboard link on the request's origin", async () => {
    const result = await runOperation(
      connectionsLink as OperationDefinition,
      {
        userId: "user-id",
        organizationId: "org",
        organizationSlug: "acme",
        role: "admin",
        via: "oauth",
      } as OperationActor,
      { project: "analytics" },
      { requestId: "req_test", origin: "https://cloud.hypequery.com" },
    );
    expect(result).toEqual({
      url: `https://cloud.hypequery.com/connect/hqcl_${"a".repeat(43)}`,
      expiresAt: "2026-11-11T12:15:00.000Z",
    });
  });

  it("is offered on the connector, where saving a password is not", () => {
    const names = connectorTools(OPERATIONS).map((tool) => tool.tool.name);
    expect(names).toContain("connections_link");
    expect(names).not.toContain("connections_save");
  });
});
