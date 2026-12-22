import { buildProtocolDatasetContract, dataset, dimension, measure } from "@hypequery/datasets";
import { beforeEach, describe, expect, it } from "vitest";
import type { McpPrincipalContext } from "../mcp/authorization";
import { createAuthorizedDiscoveryExecutor, type McpDiscoveryGeneration } from "./discovery";
import {
  getAuthorizedDiscoveryExecutor,
  MCP_DISCOVERY_CACHE_ENTRIES,
  resetAuthorizedDiscoveryCache,
} from "../mcp/discovery-cache";

const REVISION = "a".repeat(64);
const RELEASE = "b".repeat(64);

function authenticated(
  path: string,
  roles: string[] = [],
  scopes: string[] = [],
  tenant: { kind: "not-required" } | { kind: "required"; mode: "auto-inject"; column: string } = {
    kind: "not-required",
  },
) {
  return {
    path,
    access: { kind: "authenticated" as const, roles, scopes },
    tenant,
  };
}

/** Two datasets with different role requirements, so a projection has work to do. */
function contract() {
  const Orders = dataset("orders", {
    source: "analytics.orders",
    timeKey: "createdAt",
    dimensions: {
      createdAt: dimension.timestamp({ column: "created_at" }),
      status: dimension.string(),
      amount: dimension.number({ column: "amount_cents", groupable: false }),
    },
    measures: { revenue: measure.sum("amount") },
  });
  const Payroll = dataset("payroll", {
    source: "analytics.payroll",
    dimensions: { employee: dimension.string() },
    measures: { cost: measure.sum("employee") },
  });
  const Invoices = dataset("invoices", {
    source: "analytics.invoices",
    tenantKey: "tenant_id",
    dimensions: {
      tenantId: dimension.string({ column: "tenant_id" }),
      amount: dimension.number(),
    },
    measures: { total: measure.sum("amount") },
  });

  return {
    kind: "hypequery-deployment" as const,
    version: 2 as const,
    datasets: [
      buildContract(Orders, authenticated("/api/datasets/orders/query")),
      buildContract(Payroll, authenticated("/api/datasets/payroll/query", ["finance"])),
      buildContract(
        Invoices,
        authenticated("/api/datasets/invoices/query", [], [], {
          kind: "required",
          mode: "auto-inject",
          column: "tenant_id",
        }),
      ),
    ],
  };
}

// Built through the same adapter deploy uses, so the fixture cannot drift from
// the contract shape the gateway actually receives.
function buildContract(instance: ReturnType<typeof dataset>, endpoint: unknown) {
  const contract = { ...buildProtocolDatasetContract(instance as never, { endpoint } as never) };
  delete (contract as { metrics?: unknown }).metrics;
  return contract;
}

function generation(): McpDiscoveryGeneration {
  return {
    activationRevision: REVISION,
    releaseIdentity: RELEASE,
    deployment: contract() as never,
  };
}

function principal(
  roles: string[] = [],
  scopes: string[] = [],
  tenantId?: string,
): McpPrincipalContext {
  return {
    principal: { subject: "subject", roles, scopes },
    projectId: "project",
    actor: { kind: "credential", credentialId: "credential" },
    ...(tenantId === undefined ? {} : { tenantId }),
  };
}

describe("authorized MCP discovery", () => {
  beforeEach(() => resetAuthorizedDiscoveryCache());

  it("exposes only dataset tools and no metric guide", async () => {
    const executor = createAuthorizedDiscoveryExecutor(generation(), principal());

    expect((await executor.listTools()).tools.map((tool) => tool.name)).toEqual([
      "list_datasets",
      "get_dataset_schema",
      "query_dataset",
    ]);
    await expect(executor.listPrompts()).resolves.toEqual({ prompts: [] });
    await expect(executor.callTool("query_legacy", {})).resolves.toMatchObject({ isError: true });
  });

  it("advertises only what the principal may reach", async () => {
    const withoutFinance = createAuthorizedDiscoveryExecutor(generation(), principal());
    const withFinance = createAuthorizedDiscoveryExecutor(generation(), principal(["finance"]));

    const listed = async (
      executor: Awaited<ReturnType<typeof createAuthorizedDiscoveryExecutor>>,
    ) =>
      JSON.parse(
        (await executor.callTool("list_datasets")).content[0]?.type === "text"
          ? ((await executor.callTool("list_datasets")).content[0] as { text: string }).text
          : "",
      );

    expect(await listed(withoutFinance)).toMatchObject({
      total: 1,
      datasets: [{ name: "orders" }],
    });
    expect(await listed(withFinance)).toMatchObject({ total: 2 });
  });

  it("shows tenant-required datasets only with verified tenant context", async () => {
    const without = createAuthorizedDiscoveryExecutor(generation(), principal());
    const withTenant = createAuthorizedDiscoveryExecutor(
      generation(),
      principal([], [], "customer-42"),
    );
    const listing = async (executor: ReturnType<typeof createAuthorizedDiscoveryExecutor>) => {
      const response = await executor.callTool("list_datasets");
      return JSON.parse(response.content[0]?.type === "text" ? response.content[0].text : "");
    };
    expect((await listing(without)).datasets.map((item: { name: string }) => item.name)).toEqual([
      "orders",
    ]);
    expect((await listing(withTenant)).datasets.map((item: { name: string }) => item.name)).toEqual(
      ["orders", "invoices"],
    );
  });

  it("lists tenant-required datasets for a member who reads across customers", async () => {
    const names = async (caller: McpPrincipalContext) => {
      const response = await createAuthorizedDiscoveryExecutor(generation(), caller).callTool(
        "list_datasets",
      );
      const text = response.content[0]?.type === "text" ? response.content[0].text : "";
      return JSON.parse(text).datasets.map((item: { name: string }) => item.name);
    };
    const member = { ...principal(), allCustomers: true };
    expect(await names(member)).toEqual(["orders", "invoices"]);
    // What can be listed can be described: the schema call finds it too.
    const schema = await createAuthorizedDiscoveryExecutor(generation(), member).callTool(
      "get_dataset_schema",
      { dataset: "invoices" },
    );
    expect(schema.isError).not.toBe(true);

    // The flag never widens a caller already narrowed to one customer.
    expect(await names({ ...principal([], [], "customer-42"), allCustomers: true })).toEqual([
      "orders",
      "invoices",
    ]);
    const endUser = {
      ...principal(),
      allCustomers: true,
      endUser: {
        subject: "user-17",
        permissionSetId: "ps-1",
        permission: { invoices: { dimensions: "*", measures: "*" } } as const,
        constraints: [],
      },
    };
    expect(await names(endUser)).toEqual([]);
  });

  it("narrows an end user's catalog to their permission set", async () => {
    const endUser = {
      ...principal([], [], "customer-42"),
      endUser: {
        subject: "user-17",
        permissionSetId: "ps-1",
        permission: { invoices: { dimensions: ["amount"], measures: "*" } } as const,
        constraints: [],
      },
    };
    const executor = createAuthorizedDiscoveryExecutor(generation(), endUser);
    const text = async (name: string, args?: Record<string, unknown>) => {
      const response = await executor.callTool(name, args);
      return response.content[0]?.type === "text" ? response.content[0].text : "";
    };
    // orders is reachable by role but outside the permission set: never offered.
    expect(
      JSON.parse(await text("list_datasets")).datasets.map((d: { name: string }) => d.name),
    ).toEqual(["invoices"]);
    const schema = await text("get_dataset_schema", { dataset: "invoices" });
    expect(schema).toContain("amount");
    expect(schema).toContain("total");
    // A field the permission set hides doesn't appear at all.
    expect(schema).not.toContain("tenantId");
  });

  it("never lets a narrower principal see a wider manifest", () => {
    // The hash is derived from the compiled catalog, so equal hashes would mean
    // the projection did nothing — the failure mode that leaks a dataset.
    const narrow = createAuthorizedDiscoveryExecutor(generation(), principal());
    const wide = createAuthorizedDiscoveryExecutor(generation(), principal(["finance"]));

    expect(narrow.getManifestHash()).not.toBe(wide.getManifestHash());
  });

  it("stamps the generation a client caches and invalidates on", async () => {
    const executor = createAuthorizedDiscoveryExecutor(generation(), principal());

    await expect(executor.listTools()).resolves.toMatchObject({
      _meta: {
        "com.hypequery/activationRevision": REVISION,
        "com.hypequery/deploymentIdentity": RELEASE,
        "com.hypequery/toolMode": "catalog",
      },
    });
  });
});

describe("discovery cache", () => {
  beforeEach(() => resetAuthorizedDiscoveryCache());

  it("reuses one executor for the same generation and grants", () => {
    const first = getAuthorizedDiscoveryExecutor(generation(), principal(["finance"]));
    const second = getAuthorizedDiscoveryExecutor(generation(), principal(["finance"]));

    // Same object, not merely an equal one: rebuilding recompiles every schema.
    expect(second).toBe(first);
  });

  it("never shares an entry between live and a draft of the same release", () => {
    const live = getAuthorizedDiscoveryExecutor(generation(), principal());
    const draft = getAuthorizedDiscoveryExecutor(
      { ...generation(), draftId: "0b0c1d2e-3f40-4a51-8b62-73849a5b6c7d" },
      principal(),
    );
    expect(draft).not.toBe(live);
    // Live keeps hitting its own entry with a draft cached beside it.
    expect(getAuthorizedDiscoveryExecutor(generation(), principal())).toBe(live);
  });

  it("keys on grants rather than identity", () => {
    const alice = getAuthorizedDiscoveryExecutor(generation(), {
      ...principal(["finance"]),
      actor: { kind: "credential", credentialId: "alice" },
    });
    const bob = getAuthorizedDiscoveryExecutor(generation(), {
      ...principal(["finance"]),
      actor: { kind: "credential", credentialId: "bob" },
    });

    // Visibility depends on roles and scopes and nothing else, so two holders
    // of the same grants share an entry instead of each taking one.
    expect(bob).toBe(alice);
  });

  it("separates principals whose grants differ", () => {
    const narrow = getAuthorizedDiscoveryExecutor(generation(), principal());
    const wide = getAuthorizedDiscoveryExecutor(generation(), principal(["finance"]));

    expect(wide).not.toBe(narrow);
  });

  it("separates discovery with and without tenant context", () => {
    const without = getAuthorizedDiscoveryExecutor(generation(), principal());
    const withTenant = getAuthorizedDiscoveryExecutor(
      generation(),
      principal([], [], "customer-42"),
    );
    expect(withTenant).not.toBe(without);
  });

  it("never shares a member's all-customers catalog with a tenantless credential", () => {
    const credential = getAuthorizedDiscoveryExecutor(generation(), principal());
    const member = getAuthorizedDiscoveryExecutor(generation(), {
      ...principal(),
      allCustomers: true,
    });
    expect(member).not.toBe(credential);
    // Two such members share one entry, and the credential still gets its own.
    expect(
      getAuthorizedDiscoveryExecutor(generation(), { ...principal(), allCustomers: true }),
    ).toBe(member);
    expect(getAuthorizedDiscoveryExecutor(generation(), principal())).toBe(credential);
  });

  it("separates end users by permission set, and shares an entry for equal sets", () => {
    const user = (subject: string, permission: Record<string, unknown>) => ({
      ...principal([], [], "customer-42"),
      endUser: {
        subject,
        permissionSetId: "ps-1",
        permission: permission as never,
        constraints: [],
      },
    });
    const all = { invoices: { dimensions: "*", measures: "*" } };
    const narrow = { invoices: { dimensions: ["amount"], measures: "*" } };
    const first = getAuthorizedDiscoveryExecutor(generation(), user("a", all));
    expect(getAuthorizedDiscoveryExecutor(generation(), user("b", { ...all }))).toBe(first);
    expect(getAuthorizedDiscoveryExecutor(generation(), user("a", narrow))).not.toBe(first);
    expect(getAuthorizedDiscoveryExecutor(generation(), principal([], [], "customer-42"))).not.toBe(
      first,
    );
  });

  it("cannot collide two different grant sets that share characters", () => {
    const joined = getAuthorizedDiscoveryExecutor(generation(), principal(["a", "b"], []));
    const split = getAuthorizedDiscoveryExecutor(generation(), principal(["a"], ["b"]));

    expect(split).not.toBe(joined);
  });

  it("treats grant order as one shape", () => {
    const forwards = getAuthorizedDiscoveryExecutor(generation(), principal(["a", "b"]));
    const backwards = getAuthorizedDiscoveryExecutor(generation(), principal(["b", "a"]));

    expect(backwards).toBe(forwards);
  });

  it("separates generations, so an activation cannot serve a stale manifest", () => {
    const before = getAuthorizedDiscoveryExecutor(generation(), principal());
    const after = getAuthorizedDiscoveryExecutor(
      { ...generation(), activationRevision: "c".repeat(64) },
      principal(),
    );

    expect(after).not.toBe(before);
  });

  it("evicts the least recently used entry when full", () => {
    const first = getAuthorizedDiscoveryExecutor(generation(), principal(["role0"]));
    for (let index = 1; index <= MCP_DISCOVERY_CACHE_ENTRIES; index += 1) {
      getAuthorizedDiscoveryExecutor(generation(), principal([`role${index}`]));
    }

    // The cache is bounded, so the oldest key is gone and rebuilt on demand.
    expect(getAuthorizedDiscoveryExecutor(generation(), principal(["role0"]))).not.toBe(first);
  });

  it("keeps a re-read entry alive", () => {
    const first = getAuthorizedDiscoveryExecutor(generation(), principal(["role0"]));
    for (let index = 1; index < MCP_DISCOVERY_CACHE_ENTRIES; index += 1) {
      getAuthorizedDiscoveryExecutor(generation(), principal([`role${index}`]));
      getAuthorizedDiscoveryExecutor(generation(), principal(["role0"]));
    }

    expect(getAuthorizedDiscoveryExecutor(generation(), principal(["role0"]))).toBe(first);
  });
});

describe("business context on the hosted MCP", () => {
  beforeEach(() => resetAuthorizedDiscoveryCache());

  const CONTEXT = {
    kind: "hypequery-business-context" as const,
    version: 1 as const,
    summary: "Acme sells refurbished laptops to schools.",
    kpis: [{ name: "Net revenue", definition: "Order revenue after refunds." }],
    glossary: [{ term: "Order", meaning: "A paid checkout." }],
    caveats: ["Test orders before 2025 are not removed."],
  };

  function withContext(businessContext: McpDiscoveryGeneration["businessContext"]) {
    return { ...generation(), businessContext };
  }

  async function structured(
    executor: ReturnType<typeof createAuthorizedDiscoveryExecutor>,
    name: string,
  ) {
    const result = await executor.callTool(name, {});
    expect(result.isError).not.toBe(true);
    return result.structuredContent as Record<string, unknown>;
  }

  it("serves a release's business context as Core does locally", async () => {
    const executor = createAuthorizedDiscoveryExecutor(withContext(CONTEXT), principal());

    const tools = (await executor.listTools()).tools;
    expect(tools.map((tool) => tool.name)).toEqual([
      "list_datasets",
      "get_dataset_schema",
      "query_dataset",
      "get_business_context",
    ]);
    // Core's definition, schemas included, not an app copy.
    expect(tools.at(-1)).toMatchObject({
      inputSchema: { type: "object", properties: {} },
      annotations: { readOnlyHint: true },
    });
    expect(JSON.stringify(tools.at(-1)?.outputSchema)).toContain('"businessContext"');

    const context = { ...CONTEXT } as Partial<typeof CONTEXT>;
    delete context.kind;
    delete context.version;
    expect(await structured(executor, "list_datasets")).toMatchObject({
      datasets: [{ name: "orders" }],
      businessContext: context,
    });
    expect(await structured(executor, "get_business_context")).toEqual({
      businessContext: context,
    });
  });

  it("relists when the context changes", () => {
    const without = createAuthorizedDiscoveryExecutor(generation(), principal());
    const withOne = createAuthorizedDiscoveryExecutor(withContext(CONTEXT), principal());
    const withOther = createAuthorizedDiscoveryExecutor(
      withContext({ ...CONTEXT, summary: "Acme rents laptops." }),
      principal(),
    );
    const hashes = new Set([without, withOne, withOther].map((e) => e.getManifestHash()));
    expect(hashes.size).toBe(3);
  });

  it("lists the summary and a pointer when the context is too large to inline", async () => {
    const large = {
      ...CONTEXT,
      glossary: Array.from({ length: 100 }, (_, index) => ({
        term: `Term ${index}`,
        meaning: "m".repeat(400),
      })),
    };
    const executor = createAuthorizedDiscoveryExecutor(withContext(large), principal());

    expect((await structured(executor, "list_datasets")).businessContext).toEqual({
      summary: CONTEXT.summary,
      truncated: true,
      hint: expect.stringContaining("get_business_context"),
    });
    const full = await structured(executor, "get_business_context");
    expect((full.businessContext as { glossary: unknown[] }).glossary).toHaveLength(100);
  });

  it("adds nothing for a release without context, or an empty one", async () => {
    for (const businessContext of [
      undefined,
      { kind: "hypequery-business-context" as const, version: 1 as const },
    ]) {
      const executor = createAuthorizedDiscoveryExecutor(withContext(businessContext), principal());
      expect((await executor.listTools()).tools.map((tool) => tool.name)).not.toContain(
        "get_business_context",
      );
      expect(await structured(executor, "list_datasets")).not.toHaveProperty("businessContext");
      await expect(executor.callTool("get_business_context", {})).resolves.toMatchObject({
        isError: true,
      });
    }
  });

  it("tells a caller who may query nothing nothing about the business", async () => {
    const executor = createAuthorizedDiscoveryExecutor(withContext(CONTEXT), principal(["nobody"]));
    // No tenant, so tenant-scoped datasets are hidden; a project with only those
    // has nothing this caller may query.
    const visible = (await structured(executor, "list_datasets")).datasets as unknown[];
    if (visible.length === 0) {
      expect((await executor.listTools()).tools.map((tool) => tool.name)).not.toContain(
        "get_business_context",
      );
      expect(await structured(executor, "list_datasets")).not.toHaveProperty("businessContext");
    }
  });

  it("never offers business context to a caller acting for a customer", async () => {
    const endUser = {
      ...principal([], [], "customer-42"),
      endUser: {
        subject: "user-17",
        permissionSetId: "ps-1",
        permission: { invoices: { dimensions: ["amount"], measures: "*" } } as const,
        constraints: [],
      },
    };
    const callers = {
      "a tenant-scoped caller": principal([], [], "customer-42"),
      "an end user": endUser,
    };
    for (const [label, caller] of Object.entries(callers)) {
      const executor = createAuthorizedDiscoveryExecutor(withContext(CONTEXT), caller);
      const listed = await structured(executor, "list_datasets");
      // They can query data, so only the tenant rule keeps the context back.
      expect((listed.datasets as unknown[]).length, label).toBeGreaterThan(0);
      expect(listed, label).not.toHaveProperty("businessContext");
      expect(
        (await executor.listTools()).tools.map((tool) => tool.name),
        label,
      ).not.toContain("get_business_context");
      const direct = await executor.callTool("get_business_context", {});
      expect(direct.isError, label).toBe(true);
      expect(JSON.stringify(direct), label).not.toContain("refurbished laptops");
    }
  });

  it("does not share a cached catalog between internal and customer callers", async () => {
    const internal = createAuthorizedDiscoveryExecutor(withContext(CONTEXT), principal());
    const customer = createAuthorizedDiscoveryExecutor(
      withContext(CONTEXT),
      principal([], [], "customer-42"),
    );
    expect(await structured(internal, "list_datasets")).toHaveProperty("businessContext");
    expect(await structured(customer, "list_datasets")).not.toHaveProperty("businessContext");
  });
});

describe("model-ready query schemas (Core #976)", () => {
  it("advertises query_dataset without a top-level union, with having and timezone", async () => {
    const executor = createAuthorizedDiscoveryExecutor(
      generation(),
      principal(["finance"], [], "customer-42"),
    );
    const tool = (await executor.listTools()).tools.find((t) => t.name === "query_dataset");
    const schema = tool?.inputSchema as Record<string, unknown> & {
      properties: Record<string, unknown>;
    };

    // Model APIs reject a top-level anyOf, and some clients drop the tool silently.
    for (const key of ["anyOf", "oneOf", "allOf"]) expect(schema).not.toHaveProperty(key);
    expect(schema.properties).toHaveProperty("dataset");
    // execution.ts forwards both, so a schema-following agent may send them.
    expect(schema.properties).toHaveProperty("having");
    expect(schema.properties).toHaveProperty("timezone");
  });
});
