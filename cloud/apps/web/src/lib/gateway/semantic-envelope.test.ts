import {
  CLOUD_SEMANTIC_EXECUTION_KIND,
  CLOUD_SEMANTIC_EXECUTION_VERSION,
  validateCloudSemanticExecutionRequest,
} from "@hypequery-app/execution-contract";
import type { ProtocolDeploymentDataset } from "@hypequery/protocol";
import { describe, expect, it } from "vitest";
import { fieldVisibilityFor, fieldVisibilityOf } from "@/lib/embed-access/field-visibility";
import { constraintFilter, type EmbedConstraint } from "@/lib/embed-tokens/constraints";
import { endUserFieldVisibility, semanticEnvelope } from "./semantic-envelope";
import { parseTenantHeader } from "./rest-response";
import { NOT_A_MEMBER } from "@/lib/dataset-access/member";

const base = {
  requestId: "6f1d9c2e-5b4a-4c8d-9e7f-1a2b3c4d5e6f",
  projectId: "project-1",
  activationRevision: "a".repeat(64),
  datasetAccess: NOT_A_MEMBER,
  principal: { subject: "credential", roles: ["analyst"], scopes: [] },
};
const operation = { kind: "dataset", dataset: "orders", measures: ["revenue"] };
const constraints: EmbedConstraint[] = [{ filter: "region", operator: "eq", value: "emea" }];
const visibility = fieldVisibilityOf({ orders: { dimensions: "*", measures: ["revenue"] } });

/** The envelope as REST and MCP each spelled it out before they shared one. */
type Case = {
  tenantId?: string;
  customers?: "all";
  fieldVisibility?: typeof visibility;
  constraints?: readonly EmbedConstraint[];
  draftId?: string;
};

function spelledOut(input: Case) {
  const list = input.constraints ?? [];
  return validateCloudSemanticExecutionRequest({
    kind: CLOUD_SEMANTIC_EXECUTION_KIND,
    version: CLOUD_SEMANTIC_EXECUTION_VERSION,
    requestId: base.requestId,
    target: { projectId: base.projectId },
    activationRevision: base.activationRevision,
    principal: base.principal,
    ...(input.tenantId === undefined ? {} : { tenantId: input.tenantId }),
    ...(input.customers === "all" ? { customers: "all", caller: "member" } : {}),
    ...(input.fieldVisibility === undefined ? {} : { fieldVisibility: input.fieldVisibility }),
    ...(list.length === 0 ? {} : { constraints: list.map(constraintFilter) }),
    ...(input.draftId === undefined ? {} : { draftId: input.draftId }),
    operation,
  });
}

describe("semanticEnvelope", () => {
  it.each<[string, Case]>([
    ["a plain request", {}],
    ["a tenant", { tenantId: "northwind" }],
    ["every customer", { customers: "all" as const }],
    ["an end user", { tenantId: "northwind", fieldVisibility: visibility, constraints }],
    ["an end user without constraints", { fieldVisibility: visibility, constraints: [] }],
    ["a draft", { draftId: "11111111-1111-4111-8111-111111111111" }],
  ])("sends %s byte-for-byte as before", (_name, input) => {
    const shared = semanticEnvelope({
      ...base,
      tenantId: input.tenantId,
      allCustomers: input.customers === "all",
      fieldVisibility: input.fieldVisibility,
      constraints: input.constraints ?? [],
      draftId: input.draftId,
      operation,
    });
    expect(JSON.stringify(shared)).toBe(JSON.stringify(spelledOut(input)));
  });

  it("sends every customer only as a member's read", () => {
    const envelope = semanticEnvelope({ ...base, allCustomers: true, operation });
    expect(envelope).toMatchObject({ customers: "all", caller: "member" });
    expect(semanticEnvelope({ ...base, operation })).not.toHaveProperty("customers");
  });

  // Only a dashboard tile asks for a longer deadline.
  it("sends a background deadline only when one is set", () => {
    expect(semanticEnvelope({ ...base, timeoutMs: 120_000, operation })).toMatchObject({
      timeoutMs: 120_000,
    });
    expect(semanticEnvelope({ ...base, timeoutMs: undefined, operation })).not.toHaveProperty(
      "timeoutMs",
    );
  });
});

describe("endUserFieldVisibility", () => {
  const orders = {
    name: "orders",
    dimensions: [{ name: "region" }],
    measures: [{ name: "revenue" }, { name: "cost" }],
    relationships: [],
  } as unknown as ProtocolDeploymentDataset;
  const permission = { orders: { dimensions: "*", measures: ["revenue", "gone"] } } as const;

  it("trims the queried dataset's entry to the release, as fieldVisibilityFor does", () => {
    expect(endUserFieldVisibility([orders], permission, "orders")).toEqual(
      fieldVisibilityFor(orders, new Map([["orders", orders]]), permission),
    );
  });

  it("hides a dataset outside the release, or a name that isn't one", () => {
    expect(endUserFieldVisibility([orders], permission, "missing")).toEqual(fieldVisibilityOf({}));
    expect(endUserFieldVisibility([orders], permission, 42)).toEqual(fieldVisibilityOf({}));
  });
});

describe("parseTenantHeader", () => {
  const withTenant = (value?: string) =>
    new Request("https://cloud.hypequery.com/x", {
      headers: value === undefined ? {} : { "x-hypequery-tenant-id": value },
    });

  it("names no tenant without the header, and the trimmed tenant with it", () => {
    expect(parseTenantHeader(withTenant())).toEqual({ ok: true, tenantId: undefined });
    expect(parseTenantHeader(withTenant(" acme:eu-1 "))).toEqual({
      ok: true,
      tenantId: "acme:eu-1",
    });
  });

  it.each(["", "not a tenant", "x".repeat(129), "a/b"])("refuses %j", (value) => {
    expect(parseTenantHeader(withTenant(value))).toEqual({ ok: false });
  });

  it("accepts the longest tenant id", () => {
    expect(parseTenantHeader(withTenant("x".repeat(128)))).toEqual({
      ok: true,
      tenantId: "x".repeat(128),
    });
  });
});

describe("the datasets a member may use", () => {
  const visibility = { kind: "hypequery-field-visibility", version: 1, datasets: {} } as const;
  const limited = { closed: new Set(["payroll"]), visibility };
  const operation = { kind: "dataset", dataset: "orders", measures: ["revenue"] };

  it("goes to the data plane with a member's query, across every customer or not", () => {
    for (const allCustomers of [true, false])
      expect(
        semanticEnvelope({ ...base, datasetAccess: limited, allCustomers, operation }),
      ).toMatchObject({ fieldVisibility: visibility });
  });

  it("adds nothing when nothing is closed, or for an API key", () => {
    expect(semanticEnvelope({ ...base, operation })).not.toHaveProperty("fieldVisibility");
  });

  it("leaves an end user's own permission set as it is", () => {
    const own = { ...visibility, datasets: { orders: { dimensions: [], measures: ["revenue"] } } };
    expect(
      semanticEnvelope({ ...base, tenantId: "t", fieldVisibility: own as never, operation }),
    ).toMatchObject({ fieldVisibility: own });
  });
});
