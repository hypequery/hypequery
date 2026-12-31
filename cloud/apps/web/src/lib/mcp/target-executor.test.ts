import type { MCPToolExecutor } from "@hypequery/mcp";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import type { McpPrincipalContext } from "./authorization";
import type { McpSchemaNotes } from "./schema-notes";

const mocks = vi.hoisted(() => ({
  loadNotes: undefined as undefined | (() => Promise<McpSchemaNotes>),
  ledger: vi.fn(async () => []),
  // One catalog for every caller, as the discovery cache serves one per grant shape.
  catalog: {
    callTool: async () => ({
      content: [{ type: "text", text: '{"datasets":[],"total":0}' }],
      structuredContent: { datasets: [], total: 0 },
    }),
  },
  notes: {
    all: "Weeks start Monday." as string | null,
    tenants: { "tenant-a": "Only A.", "tenant-b": "Only B." } as Record<string, string | null>,
  },
  readCustomerContext: vi.fn(),
}));
vi.mock("@/db", () => ({ db: {} }));
vi.mock("../mcp-catalog/discovery", async (importOriginal) => ({
  // The all-customers rule is real: only the catalog itself is stubbed.
  readsAllCustomers: (await importOriginal<typeof import("../mcp-catalog/discovery")>())
    .readsAllCustomers,
  createMcpGatewayExecutor: () => mocks.catalog as unknown as MCPToolExecutor,
}));
vi.mock("./discovery-cache", () => ({ getAuthorizedDiscoveryExecutor: vi.fn() }));
vi.mock("./execution", () => ({ createRemoteMcpExecutor: (executor: unknown) => executor }));
vi.mock("./schema-notes", () => ({
  withSchemaNotes: (
    executor: MCPToolExecutor,
    options: { loadNotes: () => Promise<McpSchemaNotes> },
  ) => {
    mocks.loadNotes = options.loadNotes;
    return executor;
  },
}));
vi.mock("@/lib/customer-context/store", () => ({
  readCustomerContext: mocks.readCustomerContext.mockImplementation(
    async ({ tenantKey }: { tenantKey: string }) => ({
      allCustomers: mocks.notes.all,
      customer: mocks.notes.tenants[tenantKey] ?? null,
    }),
  ),
}));
vi.mock("@/lib/semantic-draft/evidence/ledger-store", () => ({
  readPublishedLedger: mocks.ledger,
}));
// Notes come from the release, never from a draft.
vi.mock("@/lib/semantic-draft/draft/store", () => {
  throw new Error("MCP notes must not read draft profiles.");
});

import { createTargetDataExecutor } from "./target-executor";

const snapshot: ActiveDeploymentContract = {
  deployment: { kind: "hypequery-deployment", version: 2, datasets: [] } as never,
  activationRevision: "revision-1",
  releaseIdentity: "release-1",
  businessContext: {
    kind: "hypequery-business-context",
    version: 1,
    glossary: [{ term: "active customer", meaning: "Ordered in 30 days" }],
  },
};

const member = {
  projectId: "project-1",
  actor: { kind: "session", userId: "member" },
  principal: { subject: "member", roles: [], scopes: [] },
} as unknown as McpPrincipalContext;

async function notesFor(principal: McpPrincipalContext, release = snapshot) {
  mocks.loadNotes = undefined;
  await createTargetDataExecutor({
    request: new Request("https://cloud.example/mcp"),
    target: { project: "acme:analytics", environment: "production" } as never,
    snapshot: release,
    principal,
    signal: new AbortController().signal,
  });
  const loadNotes = mocks.loadNotes as undefined | (() => Promise<McpSchemaNotes>);
  if (!loadNotes) throw new Error("Schema notes were not attached.");
  return loadNotes();
}

describe("get_dataset_schema notes", () => {
  beforeEach(() => vi.clearAllMocks());

  it("give an internal caller the release's glossary and ledger", async () => {
    const notes = await notesFor(member);
    expect(notes.profile).toEqual({
      glossary: [{ term: "active customer", meaning: "Ordered in 30 days" }],
    });
    expect(mocks.ledger).toHaveBeenCalledWith("project-1", "release-1");
  });

  it("give a release without context no glossary", async () => {
    const release = { ...snapshot, businessContext: undefined };
    expect((await notesFor(member, release)).profile).toEqual({});
  });

  it("never give the organisation's context to a tenant-scoped caller or an end user", async () => {
    const tenant = { ...member, tenantId: "tenant-a" } as McpPrincipalContext;
    const endUser = {
      ...member,
      actor: { kind: "credential", credentialId: "embed" },
      tenantId: "tenant-a",
      endUser: { subject: "end-user", permission: {}, constraints: [] },
    } as unknown as McpPrincipalContext;
    expect((await notesFor(tenant)).profile).toEqual({});
    expect((await notesFor(endUser)).profile).toEqual({});
  });
});

function executorFor(principal: McpPrincipalContext) {
  return createTargetDataExecutor({
    request: new Request("https://cloud.example/mcp"),
    target: { project: "acme:analytics", environment: "production" } as never,
    snapshot,
    principal,
    signal: new AbortController().signal,
  });
}

function endUserOf(tenantId: string) {
  return {
    ...member,
    actor: { kind: "credential", credentialId: "embed" },
    tenantId,
    endUser: { subject: "end-user", permission: {}, constraints: [] },
  } as unknown as McpPrincipalContext;
}

async function listed(principal: McpPrincipalContext) {
  return (await (await executorFor(principal)).callTool("list_datasets", {}))
    .structuredContent as Record<string, unknown>;
}

describe("list_datasets customer context", () => {
  beforeEach(() => {
    mocks.readCustomerContext.mockClear();
    mocks.notes.all = "Weeks start Monday.";
    mocks.notes.tenants = { "tenant-a": "Only A.", "tenant-b": "Only B." };
  });

  it("gives an end user the all-customers note and their own tenant's, labelled widest first", async () => {
    expect((await listed(endUserOf("tenant-a"))).customerContext).toBe(
      "All customers:\nWeeks start Monday.\n\nThis customer:\nOnly A.",
    );
    expect(mocks.readCustomerContext).toHaveBeenCalledWith({
      projectId: "project-1",
      tenantKey: "tenant-a",
    });
  });

  it("never gives tenant A's note to tenant B through the shared catalog, either way round", async () => {
    for (const [tenant, own, other] of [
      ["tenant-a", "Only A.", "Only B."],
      ["tenant-b", "Only B.", "Only A."],
      ["tenant-a", "Only A.", "Only B."],
    ] as const) {
      const result = JSON.stringify(await listed(endUserOf(tenant)));
      expect(result).toContain(own);
      expect(result).not.toContain(other);
    }
    // The catalog was never changed by a request that carried a note.
    expect(JSON.stringify(await mocks.catalog.callTool())).not.toContain("Only");
  });

  it("gives a tenant with no note of its own the all-customers note alone", async () => {
    expect((await listed(endUserOf("tenant-gone"))).customerContext).toBe(
      "All customers:\nWeeks start Monday.",
    );
  });

  it("leaves list_datasets unchanged when neither note exists", async () => {
    mocks.notes.all = null;
    mocks.notes.tenants = {};
    expect(await listed(endUserOf("tenant-a"))).toEqual({ datasets: [], total: 0 });
  });

  it("gives no customer context to a caller whose tenant is not from a verified end-user token", async () => {
    // An API key that names its tenant in a request header, and a member.
    const keyWithTenantHeader = {
      ...member,
      actor: { kind: "credential", credentialId: "key" },
      tenantId: "tenant-a",
    } as unknown as McpPrincipalContext;
    expect(await listed(keyWithTenantHeader)).toEqual({ datasets: [], total: 0 });
    expect(await listed(member)).toEqual({ datasets: [], total: 0 });
    expect(mocks.readCustomerContext).not.toHaveBeenCalled();
  });
});
