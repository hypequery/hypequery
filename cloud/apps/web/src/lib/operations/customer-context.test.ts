import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  readAllCustomersNote: vi.fn(),
  readTenantNote: vi.fn(),
  listTenantIdsWithNotes: vi.fn(),
  writeAllCustomersNote: vi.fn(),
  writeTenantNote: vi.fn(),
}));

vi.mock("@/lib/billing/organization-entitlements", () => ({ organizationHasEntitlement: vi.fn() }));
vi.mock("@/lib/customer-context/store", () => mocks);
vi.mock("@/lib/projects/project-target", () => ({
  resolveProjectTarget: async () => ({
    status: "found",
    target: { project: { id: "project-id" } },
  }),
}));

import { customerContextBlock } from "@/lib/customer-context/prompt";
import { customerContextGet, customerContextSet } from "./customer-context";
import type { OperationDefinition } from "./define";
import { OperationError } from "./errors";
import { OPERATIONS } from "./registry";
import { runOperation } from "./run";

const TENANT = "7d0c2c1e-3b8a-4f6e-9a51-2c4d6e8f0a1b";

const run = (operation: unknown, raw: Record<string, unknown>, role = "admin") =>
  runOperation(
    operation as OperationDefinition,
    { userId: "user-id", organizationId: "org", organizationSlug: "acme", role, via: "bearer" },
    raw,
    { requestId: "req_test", origin: "https://cloud.hypequery.com" },
  );
async function code(promise: Promise<unknown>) {
  try {
    await promise;
    return null;
  } catch (error) {
    if (error instanceof OperationError) return error.code;
    throw error;
  }
}

describe("customerContext operations", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.readAllCustomersNote.mockResolvedValue("Weeks start on Monday.");
    mocks.readTenantNote.mockResolvedValue("They report in EUR.");
    mocks.listTenantIdsWithNotes.mockResolvedValue([TENANT]);
    mocks.writeTenantNote.mockResolvedValue(true);
  });

  it("reads both layers and the exact block a customer's model receives", async () => {
    const result = await run(customerContextGet, { project: "analytics", tenant: TENANT });
    expect(result).toEqual({
      allCustomers: "Weeks start on Monday.",
      customer: { tenant: TENANT, note: "They report in EUR." },
      tenantsWithNotes: [TENANT],
      preview: customerContextBlock({
        allCustomers: "Weeks start on Monday.",
        customer: "They report in EUR.",
      }),
    });
    expect(mocks.readTenantNote).toHaveBeenCalledWith("project-id", TENANT);
  });

  it("previews only the all-customers layer when no customer is named", async () => {
    const result = (await run(customerContextGet, { project: "analytics" })) as {
      customer: unknown;
      preview: string;
    };
    expect(result.customer).toBeNull();
    expect(result.preview).toContain("All customers:\nWeeks start on Monday.");
    expect(result.preview).not.toContain("This customer:");
    expect(mocks.readTenantNote).not.toHaveBeenCalled();
  });

  it("names an unknown customer", async () => {
    mocks.readTenantNote.mockResolvedValue(undefined);
    expect(await code(run(customerContextGet, { project: "analytics", tenant: TENANT }))).toBe(
      "TENANT_NOT_FOUND",
    );
  });

  it("saves the sanitised note and says what it redacted", async () => {
    mocks.readAllCustomersNote.mockResolvedValue("Net of tax.");
    const result = (await run(customerContextSet, {
      project: "analytics",
      layer: "allCustomers",
      text: "  Net of tax.\u0000 ",
    })) as { redacted: string[]; allCustomers: string };
    expect(mocks.writeAllCustomersNote).toHaveBeenCalledWith("project-id", "Net of tax.");
    expect(result.allCustomers).toBe("Net of tax.");
    expect(result.redacted).toEqual([]);
  });

  it("writes one customer's note, and clears it when empty", async () => {
    await run(customerContextSet, {
      project: "analytics",
      layer: "customer",
      tenant: TENANT,
      text: "   ",
    });
    expect(mocks.writeTenantNote).toHaveBeenCalledWith("project-id", TENANT, null);
  });

  it("refuses an over-long note, a customer layer without a customer, and an unknown customer", async () => {
    expect(
      await code(
        run(customerContextSet, {
          project: "analytics",
          layer: "allCustomers",
          text: "x".repeat(2049),
        }),
      ),
    ).toBe("INVALID_INPUT");
    expect(
      await code(run(customerContextSet, { project: "analytics", layer: "customer", text: "x" })),
    ).toBe("INVALID_INPUT");
    mocks.writeTenantNote.mockResolvedValue(false);
    expect(
      await code(
        run(customerContextSet, {
          project: "analytics",
          layer: "customer",
          tenant: TENANT,
          text: "x",
        }),
      ),
    ).toBe("TENANT_NOT_FOUND");
    expect(mocks.writeAllCustomersNote).not.toHaveBeenCalled();
  });

  it("lets a Developer read but not write, and an Analyst do neither", async () => {
    expect(await code(run(customerContextGet, { project: "analytics" }, "member"))).toBeNull();
    expect(
      await code(
        run(
          customerContextSet,
          { project: "analytics", layer: "allCustomers", text: "x" },
          "member",
        ),
      ),
    ).toBe("FORBIDDEN");
    expect(await code(run(customerContextGet, { project: "analytics" }, "analyst"))).toBe(
      "FORBIDDEN",
    );
    expect(mocks.writeAllCustomersNote).not.toHaveBeenCalled();
  });

  it("is registered, and kept off the member connector for now", () => {
    const names = OPERATIONS.map((operation) => operation.name);
    expect(names).toContain("customerContext.get");
    expect(names).toContain("customerContext.set");
    expect(customerContextGet.surfaces?.connector).toBe(false);
    expect(customerContextSet.surfaces?.connector).toBe(false);
  });
});
