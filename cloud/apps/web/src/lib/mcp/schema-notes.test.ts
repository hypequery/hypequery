import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { buildProtocolDatasetContract, dataset, dimension, measure } from "@hypequery/datasets";
import { describe, expect, it, vi } from "vitest";
import type { OnboardingEntry } from "@/lib/semantic-draft/ledger/ledger";
import type { McpPrincipalContext } from "./authorization";
import { createAuthorizedDiscoveryExecutor } from "../mcp-catalog/discovery";
import { handleMcpGatewayRequest } from "./gateway";
import {
  annotateContractFeatures,
  withSchemaNotes,
  type McpSchemaNotes,
  type McpSchemaNotesAudience,
} from "./schema-notes";

const ENDPOINT = "https://cloud.example.com/api/gateway/acme/mcp";

const Orders = dataset("orders", {
  source: "analytics.orders",
  timeKey: "createdAt",
  dimensions: {
    createdAt: dimension.timestamp({ column: "created_at" }),
    status: dimension.string({ description: "Order lifecycle state." }),
    amount: dimension.number({
      column: "amount_cents",
      description: "Gross order value in cents.",
      synonyms: ["gross"],
    }),
  },
  measures: { revenue: measure.sum("amount", { synonyms: ["sales"] }) },
});

function deployment() {
  const contract = {
    ...buildProtocolDatasetContract(
      Orders as never,
      {
        endpoint: {
          path: "/api/datasets/orders/query",
          access: { kind: "authenticated", roles: [], scopes: [] },
          tenant: { kind: "not-required" },
        },
      } as never,
    ),
  };
  delete (contract as { metrics?: unknown }).metrics;
  return { kind: "hypequery-deployment" as const, version: 2 as const, datasets: [contract] };
}

const ASSUMPTION: OnboardingEntry = {
  id: "entry-1",
  logicalKey: "orders.revenue.refunds",
  kind: "assumption",
  claim: "Revenue excludes refunded orders.",
  evidence: "Sample row from customer Globex: status=refunded amount=1200",
  proof: null,
  confidence: "medium",
  impact: "Totals run lower than gross bookings.",
  appliesTo: { tables: ["analytics.orders"], measures: ["orders.revenue"] },
  status: "active",
  fingerprint: "f",
  recordedAt: "2026-11-01T00:00:00.000Z",
};

const NOTES: McpSchemaNotes = {
  ledger: [ASSUMPTION],
  profile: {
    glossary: [
      { term: "Sales", meaning: "Recognised revenue after refunds." },
      { term: "Gross", meaning: "Before refunds and discounts." },
    ],
  },
};

const MEMBER: McpPrincipalContext = {
  principal: { subject: "subject", roles: [], scopes: [] },
  projectId: "project",
  actor: { kind: "credential", credentialId: "credential" },
};

const END_USER: McpPrincipalContext = {
  ...MEMBER,
  tenantId: "customer-42",
  endUser: {
    subject: "user-17",
    permissionSetId: "ps-1",
    // amount is hidden: its description and the "Gross" term must not appear.
    permission: { orders: { dimensions: ["status", "createdAt"], measures: "*" } } as never,
    constraints: [],
  },
};

function executor(
  principal: McpPrincipalContext,
  loadNotes: () => Promise<McpSchemaNotes> = async () => NOTES,
) {
  const discovery = createAuthorizedDiscoveryExecutor(
    {
      activationRevision: "a".repeat(64),
      releaseIdentity: "b".repeat(64),
      deployment: deployment() as never,
    },
    principal,
  );
  const audience: McpSchemaNotesAudience = principal.endUser ? "end-user" : "member";
  return withSchemaNotes(discovery, { contract: deployment() as never, audience, loadNotes });
}

async function schema(principal: McpPrincipalContext, loadNotes?: () => Promise<McpSchemaNotes>) {
  const result = await executor(principal, loadNotes).callTool("get_dataset_schema", {
    dataset: "orders",
  });
  return result.structuredContent as {
    measures: { name: string; confidence?: string; caveats?: string[] }[];
    glossary?: { term: string; meanings: string[]; alsoCalled: string[]; fields: string[] }[];
  };
}

describe("caveats and glossary on get_dataset_schema", () => {
  it("gives a member each measure's confidence and caveats, without the evidence", async () => {
    const { measures } = await schema(MEMBER);
    const revenue = measures.find((item) => item.name === "revenue")!;

    expect(revenue.confidence).not.toBe("high");
    expect(revenue.caveats).toContain(
      "Revenue excludes refunded orders. (Totals run lower than gross bookings.)",
    );
    expect(JSON.stringify(measures)).not.toContain("Globex");
  });

  it("gives an end user the confidence and a generic caveat, never the team's notes", async () => {
    const { measures } = await schema(END_USER);
    const revenue = measures.find((item) => item.name === "revenue")!;

    expect(revenue.confidence).toMatch(/^(medium|low)$/);
    expect(revenue.caveats).toHaveLength(1);
    expect(JSON.stringify(measures)).not.toContain("refunded");
  });

  it("maps glossary terms to fields, narrowed to what the caller can see", async () => {
    const member = await schema(MEMBER);
    expect(member.glossary).toContainEqual({
      term: "Sales",
      meanings: ["Recognised revenue after refunds."],
      alsoCalled: [],
      fields: ["revenue"],
    });
    expect(member.glossary?.some((entry) => entry.term === "Gross")).toBe(true);

    const endUser = JSON.stringify((await schema(END_USER)).glossary);
    expect(endUser).toContain("Sales");
    expect(endUser).not.toContain("Gross");
    expect(endUser).not.toContain("amount");
  });

  it("reads notes once per request and serves the schema without them if they fail", async () => {
    const load = vi.fn(async () => NOTES);
    const wrapped = executor(MEMBER, load);
    await wrapped.callTool("get_dataset_schema", { dataset: "orders" });
    await wrapped.callTool("get_dataset_schema", { dataset: "orders" });
    await wrapped.callTool("list_datasets", {});
    expect(load).toHaveBeenCalledTimes(1);

    vi.spyOn(console, "error").mockImplementation(() => {});
    const bare = await schema(MEMBER, async () => {
      throw new Error("database down");
    });
    expect(bare.measures[0]).not.toHaveProperty("caveats");
    expect(bare).not.toHaveProperty("glossary");
  });

  it("reaches a real MCP client, whose output-schema check accepts the notes", async () => {
    const client = new Client({ name: "agent", version: "0.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(ENDPOINT), {
        fetch: async (url, init) =>
          handleMcpGatewayRequest(new Request(url, init as RequestInit), {
            createExecutor: () => executor(MEMBER),
          }),
      }),
    );
    await client.listTools();
    const result = await client.callTool({
      name: "get_dataset_schema",
      arguments: { dataset: "orders" },
    });

    expect(result.isError).toBeFalsy();
    expect(JSON.stringify(result.structuredContent)).toContain("Revenue excludes refunded orders.");
    await client.close();
  });
});

describe("filter operators on get_dataset_schema", () => {
  const column = (name: string) => ({ kind: "column", column: name });
  const contract = {
    kind: "hypequery-deployment",
    version: 2,
    datasets: [
      {
        name: "events",
        timeField: "event_time",
        dimensions: [
          {
            name: "event_time",
            type: "timestamp",
            source: column("event_time"),
            filterable: true,
            groupable: true,
          },
          {
            name: "country",
            type: "string",
            source: column("country"),
            filterable: true,
            groupable: true,
          },
          {
            name: "session_id",
            type: "string",
            source: column("session_id"),
            filterable: false,
            groupable: false,
          },
        ],
        measures: [],
        filters: [],
        relationships: [],
      },
      {
        name: "users",
        dimensions: [
          {
            name: "is_internal",
            type: "boolean",
            source: column("is_internal"),
            filterable: true,
            groupable: true,
          },
          {
            name: "signup_at",
            type: "timestamp",
            source: column("signup_at"),
            filterable: true,
            groupable: true,
          },
          {
            name: "role_label",
            type: "string",
            source: { kind: "sql", sql: "upper(role)" },
            filterable: true,
            groupable: true,
          },
        ],
        measures: [],
        // A declared filter narrows its field and opts into null checks.
        filters: [{ name: "signup_at", field: "signup_at", operators: ["gte", "lt", "isNull"] }],
        relationships: [],
      },
    ],
  };
  const schema = {
    name: "events",
    dimensions: [
      { name: "event_time", type: "timestamp", filterable: true, groupable: true },
      { name: "country", type: "string", filterable: true, groupable: true },
      { name: "session_id", type: "string", filterable: false, groupable: false },
    ],
    measures: [],
    filters: [],
    relationships: [
      {
        name: "user",
        target: "users",
        fields: ["user.is_internal", "user.signup_at", "user.role_label"],
      },
    ],
  };

  it("lists every filterable field the caller sees with the operators the data plane accepts", () => {
    const filters = annotateContractFeatures(schema, contract as never).filters as {
      name: string;
      type: string;
      operators: string[];
    }[];
    const byName = new Map(filters.map((filter) => [filter.name, filter]));
    expect([...byName.keys()].sort()).toEqual([
      "country",
      "event_time",
      "user.is_internal",
      "user.signup_at",
    ]);
    // Undeclared: the value operators the type can use, no null checks (RFC 0023).
    expect(byName.get("country")?.operators).toEqual(["eq", "neq", "in", "notIn", "like"]);
    expect(byName.get("user.is_internal")).toEqual({
      name: "user.is_internal",
      type: "boolean",
      operators: ["eq", "neq", "in", "notIn"],
    });
    expect(byName.get("event_time")?.operators).toContain("between");
    // Declared on the target: its own operators, null check included.
    expect(byName.get("user.signup_at")?.operators).toEqual(["gte", "lt", "isNull"]);
  });

  it("keeps a declared filter Core already listed as Core wrote it", () => {
    const declared = { name: "country", type: "string", operators: ["eq"] };
    const filters = annotateContractFeatures({ ...schema, filters: [declared] }, contract as never)
      .filters as { name: string }[];
    expect(filters[0]).toEqual(declared);
    expect(filters.filter((filter) => filter.name === "country")).toHaveLength(1);
  });
});
