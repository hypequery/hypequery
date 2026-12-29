import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

vi.mock("@/lib/projects/project-target", () => ({
  resolveProjectTarget: async () => ({ status: "found", target: { project: { id: "p1" } } }),
}));
vi.mock("@/lib/billing/organization-entitlements", () => ({
  organizationHasEntitlement: async () => true,
}));

import { limitsAgainst } from "@/lib/dataset-access/limits-against";
import { limitedRefusal, needsEveryDataset } from "./dataset-limits";
import type { OperationDefinition } from "./define";
import { OPERATIONS } from "./registry";
import { runOperation } from "./run";

const actor = {
  userId: "u1",
  organizationId: "o1",
  organizationSlug: "acme",
  role: "member",
  via: "management-token",
} as const;
const limit = { id: "l1", name: "payroll", tables: [], known: [] };

beforeEach(() => {
  vi.mocked(limitsAgainst).mockReset().mockResolvedValue([]);
});

describe("operations for a member some datasets are closed to", () => {
  // A new operation is refused until someone decides what it shows; review this list with it.
  it("pins the project operations that stay open", () => {
    expect(
      OPERATIONS.filter((o) => o.scope === "project" && !needsEveryDataset(o))
        .map((o) => o.name)
        .sort(),
    ).toMatchInlineSnapshot(`
      [
        "connections.get",
        "connections.test",
        "customerAccess.get",
        "customerApp.get",
        "customerContext.get",
        "customerLimits.get",
        "customerSettings.get",
        "drafts.list",
        "jwtIssuer.get",
        "logs.get",
        "logs.query",
        "oidcClient.get",
        "projects.connectInfo",
        "projects.get",
        "releases.list",
        "releases.status",
        "signingKeys.list",
        "tenants.list",
      ]
    `);
  });

  it("says a publish or rollback was refused, rather than something opened", () => {
    for (const name of ["drafts.promote", "releases.rollback"]) {
      const operation = OPERATIONS.find((o) => o.name === name)!;
      expect(needsEveryDataset(operation)).toBe(true);
      expect(limitedRefusal(operation)).toContain("can't publish or roll back");
    }
    expect(limitedRefusal({ name: "drafts.get" })).toContain("can't open this");
  });

  it("refuses the rest before running them, naming no dataset", async () => {
    vi.mocked(limitsAgainst).mockResolvedValue([limit]);
    const handler = vi.fn();
    const operation = {
      name: "drafts.get",
      scope: "project",
      capability: "deployment:publish",
      input: z.object({ project: z.string() }),
      output: z.object({}),
      errors: [],
      handler,
    } as unknown as OperationDefinition;
    const run = () =>
      runOperation(
        operation,
        actor as never,
        { project: "a" },
        { requestId: "r", origin: "https://x" },
      );
    const refused = await run().catch((error: Error) => error);
    expect(refused).toMatchObject({ code: "FORBIDDEN" });
    expect(String((refused as Error).message)).not.toContain("payroll");
    expect(handler).not.toHaveBeenCalled();
    vi.mocked(limitsAgainst).mockResolvedValue([]);
    handler.mockResolvedValue({});
    await run();
    expect(handler).toHaveBeenCalled();
  });
});
