import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  loadOrCreateDraft: vi.fn(),
  saveSetupAnswers: vi.fn(),
  readActiveDeploymentContract: vi.fn(),
  contractCustomerScope: vi.fn(),
}));

vi.mock("@/lib/billing/organization-entitlements", () => ({ organizationHasEntitlement: vi.fn() }));
vi.mock("@/lib/semantic-draft/draft/store", () => ({
  loadOrCreateDraft: mocks.loadOrCreateDraft,
  saveSetupAnswers: mocks.saveSetupAnswers,
}));
vi.mock("@/lib/semantic-draft/setup/setup", () => ({
  setupTables: () => [{ name: "orders" }, { name: "accounts" }],
}));
vi.mock("@/lib/control-plane/active-contract", () => ({
  readActiveDeploymentContract: mocks.readActiveDeploymentContract,
}));
vi.mock("@/lib/customer-access/project-tables-store", () => ({
  readProjectTables: async () => null,
}));
vi.mock("@/lib/customer-access/contract-customer-scope", () => ({
  contractCustomerScope: mocks.contractCustomerScope,
  flaggedCustomerScope: (items: { candidate: string | null }[]) =>
    items.filter((item) => item.candidate),
}));
vi.mock("@/lib/projects/project-target", () => ({
  resolveProjectTarget: async () => ({
    status: "found",
    target: {
      project: { id: "project-id" },
      target: { id: "target-id" },
    },
  }),
}));

import type { OperationDefinition } from "./define";
import { OperationError } from "./errors";
import { customerScopeConfirmShared, customerScopeList, samplePolicySet } from "./customer-scope";
import { draftsSetup } from "./draft-onboarding";
import { connectorTools } from "@/lib/connector/tools";
import { runOperation } from "./run";

const draft = "00000000-0000-4000-8000-000000000009";
const run = (operation: unknown, raw: Record<string, unknown>) =>
  runOperation(
    operation as OperationDefinition,
    {
      userId: "user-id",
      organizationId: "org",
      organizationSlug: "acme",
      role: "admin",
      via: "oauth",
    },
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
const answers = {
  description: "B2B SaaS billing",
  audiences: ["customers", "customers"],
  tables: ["orders", "orders"],
  priorityMetrics: "MRR",
  anchor: { metric: "MRR", value: "42000", period: "October", source: "Stripe" },
};

describe("onboarding operations", () => {
  beforeEach(() => vi.clearAllMocks());

  it("saves setup answers at the read revision, deduplicated, for tables in the schema", async () => {
    mocks.loadOrCreateDraft.mockResolvedValue({ revision: 3, archived: false, schema: {} });
    const raw = { project: "analytics", draft, expectedRevision: 3, answers };

    await expect(run(draftsSetup, raw)).resolves.toMatchObject({
      revision: 4,
      answers: { tables: ["orders"], audiences: ["customers"] },
    });
    expect(await code(run(draftsSetup, { ...raw, expectedRevision: 2 }))).toBe("STALE_REVISION");
    expect(
      await code(run(draftsSetup, { ...raw, answers: { ...answers, tables: ["invoices"] } })),
    ).toBe("INVALID_INPUT");
  });

  it("refuses to confirm a dataset as shared, which nothing records any more", async () => {
    expect(
      await code(
        run(customerScopeConfirmShared, { project: "analytics", dataset: "plans", confirm: true }),
      ),
    ).toBe("NOTHING_TO_CONFIRM");
    const names = connectorTools([customerScopeConfirmShared as OperationDefinition]).map(
      (t) => t.tool.name,
    );
    expect(names).not.toContain("customer_scope_confirm_shared");
  });

  it("lists every flagged dataset, however it was confirmed before", async () => {
    mocks.readActiveDeploymentContract.mockResolvedValue({ deployment: {} });
    mocks.contractCustomerScope.mockReturnValue([
      { dataset: "plans", scoped: false, scopedBy: null, candidate: "account_id", via: null },
      { dataset: "orders", scoped: true, scopedBy: "account_id", candidate: null, via: null },
    ]);
    expect(await run(customerScopeList, { project: "analytics" })).toMatchObject({
      unsettled: 1,
      datasets: [
        { dataset: "plans", shared: false },
        { dataset: "orders", shared: false },
      ],
    });
  });

  it("keeps the sample-value policy setter off the connector", () => {
    const names = connectorTools([samplePolicySet as OperationDefinition]).map((t) => t.tool.name);
    expect(names).not.toContain("sample_policy_set");
  });
});
