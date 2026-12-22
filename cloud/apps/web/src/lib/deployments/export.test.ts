import { describe, expect, it } from "vitest";
import ts from "typescript";
import { defineCloudPublication } from "@hypequery/datasets";
import { prepareProtocolDeploymentContract } from "@hypequery/protocol";
import { exportCloudPublication } from "./export";

const contract = {
  kind: "hypequery-deployment",
  version: 2,
  datasets: [
    {
      name: "orders",
      source: "orders",
      description: "Paid orders · revenue",
      tenant: { kind: "required", field: "tenantId" },
      dimensions: [
        {
          name: "tenantId",
          type: "string",
          source: { kind: "column", column: "tenant_id" },
          filterable: true,
          groupable: true,
        },
      ],
      measures: [{ name: "revenue", aggregation: "sum", field: "amount", filters: [] }],
      filters: [],
      relationships: [],
      limits: { maxResultSize: 100 },
      endpoint: {
        path: "/orders/query",
        access: { kind: "authenticated", roles: ["finance"], scopes: ["orders:read"] },
        tenant: { kind: "required", mode: "auto-inject", column: "tenant_id" },
        maxLimit: 100,
      },
    },
  ],
};

describe("the app's publication export", () => {
  it("compiles to a loadable cloud export with exactly the reviewed contract identity", () => {
    const result = exportCloudPublication(contract);
    const compiled = ts.transpileModule(result.source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    });
    const exports: { cloud?: unknown } = {};
    new Function("exports", compiled.outputText)(exports);
    expect(prepareProtocolDeploymentContract(exports.cloud).identity).toBe(
      prepareProtocolDeploymentContract(contract).identity,
    );
    expect(result.identity).toBe(prepareProtocolDeploymentContract(exports.cloud).identity);
    expect(result.source).not.toContain("process.env");
  });
  it("exports the business profile beside the contract through defineCloudPublication", () => {
    const result = exportCloudPublication(contract, {
      summary: " Refurbished laptops for schools ",
      glossary: [{ term: "active customer", meaning: "Ordered in 30 days" }],
    });
    const compiled = ts.transpileModule(result.source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    });
    const exports: { cloud?: { deployment?: unknown; businessContext?: unknown } } = {};
    const required: string[] = [];
    new Function("exports", "require", compiled.outputText)(exports, (name: string) => {
      required.push(name);
      return { defineCloudPublication };
    });
    expect(required).toEqual(["@hypequery/datasets"]);
    expect(exports.cloud).toMatchObject({ kind: "hypequery-cloud-publication", version: 1 });
    expect(prepareProtocolDeploymentContract(exports.cloud?.deployment).identity).toBe(
      result.identity,
    );
    expect(exports.cloud?.businessContext).toEqual({
      kind: "hypequery-business-context",
      version: 1,
      summary: "Refurbished laptops for schools",
      glossary: [{ term: "active customer", meaning: "Ordered in 30 days" }],
    });
  });
  it("keeps the plain contract export when the profile is empty", () => {
    const result = exportCloudPublication(contract, { summary: " ", goals: [] });
    expect(result.source).not.toContain("defineCloudPublication");
    expect(result.source).toContain("export const cloud = {");
  });
  it("refuses invalid or empty publications", () => {
    expect(() => exportCloudPublication({ ...contract, datasets: [] })).toThrow("Add a dataset");
    expect(() => exportCloudPublication({ kind: "not-a-contract" })).toThrow();
  });
});
