import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { verifyDeploymentBundle } from "@hypequery/deployment";
import {
  prepareProtocolDeploymentContract,
  type ProtocolDeploymentContract,
} from "@hypequery/protocol";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getStoredClickHouseConnection: vi.fn(),
  probeMeasures: vi.fn(),
  verifyMeasures: vi.fn(async () => []),
  reusableMeasureChecks: vi.fn((): unknown => null),
}));
vi.mock("@hypequery/onboard-engine/measure-checks", () => ({
  verifyMeasures: mocks.verifyMeasures,
  reusableMeasureChecks: mocks.reusableMeasureChecks,
}));
vi.mock("@/lib/clickhouse/connection-store", () => ({
  getStoredClickHouseConnection: mocks.getStoredClickHouseConnection,
}));
vi.mock("@hypequery/onboard-engine/introspection", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@hypequery/onboard-engine/introspection")>()),
  probeMeasures: mocks.probeMeasures,
}));
vi.mock("@/lib/control-plane/postgres", () => ({ storeAndActivateRelease: vi.fn() }));
vi.mock("@/lib/control-plane/deployment-operations", () => ({
  markDeploymentOperationValidating: vi.fn(),
}));

import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import type { ProvisionedDeploymentTarget } from "@/lib/projects/provisioning";
import { buildChatBundle, draftIdentityOf, gateDiscovery, publishGates } from "./publish";
import { businessContextIdentity } from "../draft/business-context";
import { prepareAuthoredContract, upgradeContract2To3 } from "@/lib/contracts";
import { CONTRACT_V3_FIXTURE } from "@/lib/contracts/contracts.fixtures";

const target = { project: "acme:analytics", environment: "production" };
const provisioned = {
  project: { id: "project-id" },
  target,
} as unknown as ProvisionedDeploymentTarget;

const schema: DiscoveredSchema = {
  database: "analytics",
  truncated: false,
  tables: [
    {
      name: "orders",
      comment: "",
      supported: true,
      columns: [
        { name: "status", type: "String", comment: "", supported: true },
        { name: "amount", type: "Float64", comment: "", supported: true },
      ],
    },
  ],
};

function chatContract(endpointRoles: string[] = []): ProtocolDeploymentContract {
  return prepareProtocolDeploymentContract({
    kind: "hypequery-deployment",
    version: 2,
    datasets: [
      {
        name: "orders",
        description: "Every paid order.",
        source: "orders",
        tenant: { kind: "not-required" },
        dimensions: [
          {
            name: "status",
            type: "string",
            source: { kind: "column", column: "status" },
            filterable: true,
            groupable: true,
            label: "Status",
            description: "Where the order is.",
          },
        ],
        measures: [
          {
            name: "revenue",
            aggregation: "sum",
            field: "amount",
            filters: [],
            label: "Revenue",
            description: "Total paid order value.",
            synonyms: ["sales"],
          },
        ],
        filters: [],
        relationships: [],
        endpoint: {
          access: { kind: "authenticated", roles: endpointRoles, scopes: [] },
          tenant: { kind: "not-required" },
        },
      },
    ],
  }).contract;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.verifyMeasures.mockResolvedValue([]);
  mocks.getStoredClickHouseConnection.mockResolvedValue({
    host: "https://clickhouse.example.com",
    database: "analytics",
    username: "reader",
    password: "secret",
  });
  mocks.probeMeasures.mockResolvedValue([{ dataset: "orders", measure: "revenue", status: "ok" }]);
});

describe("buildChatBundle", () => {
  it("builds a closed bundle the CLI verifier accepts", async () => {
    const contract = chatContract();
    const bundle = buildChatBundle(contract, target);
    const directory = await mkdtemp(path.join(tmpdir(), "hq-chat-bundle-"));
    try {
      for (const file of bundle.files) {
        await writeFile(
          path.join(directory, file.path),
          Buffer.from(file.contentsBase64, "base64"),
        );
      }
      const verified = await verifyDeploymentBundle(directory);
      expect(verified.identity).toBe(bundle.bundle.identity);
      expect(verified.manifest.source).toBeUndefined();
      expect(bundle.bundle.manifest.deployment.identity).toBe(draftIdentityOf(contract));
      expect(bundle.release).toMatchObject({ bundleIdentity: bundle.bundle.identity, target });
      expect(bundle.files.map((file) => file.path)).toEqual(["bundle.json", "deployment.json"]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("publishes a draft with a contract 3 feature as contract 3, and the CLI verifier accepts it", async () => {
    const working = upgradeContract2To3(prepareAuthoredContract(CONTRACT_V3_FIXTURE).contract);
    const bundle = buildChatBundle(working, target);
    expect(bundle.bundle.contract.version).toBe(3);
    const directory = await mkdtemp(path.join(tmpdir(), "hq-chat-bundle-v3-"));
    try {
      for (const file of bundle.files)
        await writeFile(
          path.join(directory, file.path),
          Buffer.from(file.contentsBase64, "base64"),
        );
      const verified = await verifyDeploymentBundle(directory);
      expect(verified.identity).toBe(bundle.bundle.identity);
      expect(verified.contract.version).toBe(3);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("publishes a draft edited in the contract 3 shape at contract 2 while it uses no contract 3 feature", () => {
    const contract = chatContract();
    const bundle = buildChatBundle(upgradeContract2To3(contract), target);
    expect(bundle.bundle.contract.version).toBe(2);
    expect(bundle.bundle.identity).toBe(buildChatBundle(contract, target).bundle.identity);
  });

  it("publishes the business profile in the same immutable release", async () => {
    const bundle = buildChatBundle(chatContract(), target, {
      summary: "Grocery delivery",
      glossary: [{ term: "active customer", meaning: "Ordered in 30 days" }],
    });
    const directory = await mkdtemp(path.join(tmpdir(), "hq-chat-context-bundle-"));
    try {
      for (const file of bundle.files) {
        await writeFile(
          path.join(directory, file.path),
          Buffer.from(file.contentsBase64, "base64"),
        );
      }
      const verified = await verifyDeploymentBundle(directory);
      expect(verified.identity).toBe(bundle.bundle.identity);
      expect(verified.manifest.version).toBe(2);
      expect(verified.businessContext).toEqual({
        kind: "hypequery-business-context",
        version: 1,
        summary: "Grocery delivery",
        glossary: [{ term: "active customer", meaning: "Ordered in 30 days" }],
      });
      expect(bundle.files.map((file) => file.path)).toEqual([
        "bundle.json",
        "deployment.json",
        "business-context.json",
      ]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("stays a version 1 bundle when the profile says nothing", () => {
    const bundle = buildChatBundle(chatContract(), target, { summary: " ", goals: [] });
    expect(bundle.bundle.manifest.version).toBe(1);
    expect(bundle.bundle.manifest.businessContext).toBeUndefined();
    expect(bundle.releaseIdentity).toBe(buildChatBundle(chatContract(), target).releaseIdentity);
  });

  it("gives a glossary-only change a different release identity", () => {
    const release = (meaning: string) =>
      buildChatBundle(chatContract(), target, {
        glossary: [{ term: "active customer", meaning }],
      }).releaseIdentity;
    expect(release("Ordered in 30 days")).not.toBe(release("Ordered in 90 days"));
  });

  it("names the business context the working copy's changes are compared with", () => {
    const profile = { glossary: [{ term: "Order", meaning: "Any order." }] };
    const bundle = buildChatBundle(chatContract(), target, profile);
    // hasWorkingChanges compares this identity, so "changed" means "a save writes a new bundle".
    expect(bundle.bundle.manifest.businessContext?.identity).toBe(businessContextIdentity(profile));
    const file = bundle.files.find((entry) => entry.path === "business-context.json");
    expect(Buffer.from(file!.contentsBase64, "base64").toString()).toContain("Any order.");
    expect(businessContextIdentity({ summary: " ", goals: [] })).toBeNull();
  });

  it("is content-addressed: the same draft yields the same release", () => {
    expect(buildChatBundle(chatContract(), target).releaseIdentity).toBe(
      buildChatBundle(chatContract(), target).releaseIdentity,
    );
  });

  it("rejects an invalid contract", () => {
    expect(() => buildChatBundle({ kind: "nope" }, target)).toThrow();
    expect(draftIdentityOf({ kind: "nope" })).toBeNull();
  });
});

describe("gate 5: MCP discovery", () => {
  it("passes when every dataset is listed with its description", async () => {
    const contract = chatContract();
    const result = await gateDiscovery(contract, buildChatBundle(contract, target), "user-id");
    expect(result).toEqual({ gate: "discovery", ok: true, issues: [] });
  });

  it("passes a tenant-scoped dataset, which clients naming a tenant list", async () => {
    const base = chatContract();
    const scoped = prepareProtocolDeploymentContract({
      ...base,
      datasets: base.datasets.map((dataset) => ({
        ...dataset,
        tenant: { kind: "required", field: "status" },
        endpoint: {
          ...dataset.endpoint!,
          tenant: { kind: "required", mode: "auto-inject", column: "status" },
        },
      })),
    }).contract;
    const result = await gateDiscovery(scoped, buildChatBundle(scoped, target), "user-id");
    expect(result).toEqual({ gate: "discovery", ok: true, issues: [] });
  });

  it("fails when a dataset would be hidden from environment credentials", async () => {
    const contract = chatContract(["finance"]);
    const result = await gateDiscovery(contract, buildChatBundle(contract, target), "user-id");
    expect(result.ok).toBe(false);
    expect(result.issues[0]?.path).toBe("$.datasets[0]");
  });
});

describe("publishGates", () => {
  it("runs all five gates and returns the bundle", async () => {
    const { gates, bundle } = await publishGates(provisioned, chatContract(), schema, "user-id");
    expect(gates.map((gate) => [gate.gate, gate.ok])).toEqual([
      ["protocol", true],
      ["schema", true],
      ["copy", true],
      ["execution", true],
      ["discovery", true],
    ]);
    expect(bundle?.releaseIdentity).toMatch(/^[0-9a-f]{64}$/);
  });

  it("carries the business profile into the bundle it returns", async () => {
    const { bundle } = await publishGates(provisioned, chatContract(), schema, "user-id", [], {
      businessProfile: { glossary: [{ term: "active customer", meaning: "Ordered in 30 days" }] },
    });
    expect(bundle?.bundle.manifest.businessContext?.path).toBe("business-context.json");
  });

  it("fails the copy gate, not the publish, for business context Core refuses", async () => {
    const { gates, bundle } = await publishGates(
      provisioned,
      chatContract(),
      schema,
      "user-id",
      [],
      {
        businessProfile: {
          glossary: [
            { term: "Active customer", meaning: "30 days" },
            { term: "active customer", meaning: "90 days" },
          ],
        },
      },
    );
    expect(bundle).toBeNull();
    expect(gates.map((gate) => [gate.gate, gate.ok])).toEqual([
      ["protocol", true],
      ["schema", true],
      ["copy", false],
      ["execution", false],
      ["discovery", false],
    ]);
    expect(gates.find((gate) => gate.gate === "copy")?.issues).toContainEqual({
      path: "$.businessProfile.glossary[1].term",
      message: "Review this business context before publishing.",
    });
    expect(mocks.verifyMeasures).not.toHaveBeenCalled();
  });

  it("retains independent cells for clean measures when another static issue blocks smoke probes", async () => {
    const checks = [
      {
        check: "M1",
        dataset: "orders",
        measure: "revenue",
        outcome: "passed",
        applicable: true,
        fingerprint: "current",
        proof: null,
        reason: "Routes agree.",
      },
    ];
    mocks.verifyMeasures.mockResolvedValueOnce(checks as never);
    const { gates } = await publishGates(
      provisioned,
      chatContract(),
      { ...schema, tables: [] },
      "user-id",
    );
    expect(gates.find((gate) => gate.gate === "execution")?.measureChecks).toEqual(checks);
  });
  it("reuses stored measure checks that still stand, unless a fresh run is asked for", async () => {
    const stored = [{ dataset: "orders", measure: "revenue", check: "M1", outcome: "passed" }];
    mocks.reusableMeasureChecks.mockReturnValue(stored);
    const { gates } = await publishGates(
      provisioned,
      chatContract(),
      { ...schema, tables: [] },
      "user-id",
    );
    expect(mocks.verifyMeasures).not.toHaveBeenCalled();
    expect(gates.find((gate) => gate.gate === "execution")?.measureChecks).toEqual(stored);
    await publishGates(provisioned, chatContract(), { ...schema, tables: [] }, "user-id", [], {
      fresh: true,
    });
    expect(mocks.verifyMeasures).toHaveBeenCalledOnce();
    mocks.reusableMeasureChecks.mockReturnValue(null);
  });
  it("does not probe ClickHouse while schema references fail", async () => {
    const { gates } = await publishGates(
      provisioned,
      chatContract(),
      { ...schema, tables: [] },
      "user-id",
    );
    expect(gates.find((gate) => gate.gate === "execution")?.ok).toBe(false);
    expect(mocks.probeMeasures).not.toHaveBeenCalled();
    expect(mocks.verifyMeasures).toHaveBeenCalledWith(
      expect.any(Object),
      expect.any(Function),
      { ...schema, tables: [] },
      chatContract(),
    );
  });
});
