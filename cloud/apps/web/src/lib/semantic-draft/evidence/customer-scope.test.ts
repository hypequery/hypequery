import { describe, expect, it } from "vitest";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import { customerScopeFinding } from "./customer-scope";

const column = (name: string) => ({ name, type: "String", supported: true });
const schema = {
  database: "hq_saas",
  tables: [
    { name: "tenants", columns: [column("tenant_id"), column("name")] },
    { name: "invoices", columns: [column("invoice_id"), column("tenant_id")] },
    { name: "events", columns: [column("event_id"), column("tenant_id")] },
  ],
} as unknown as DiscoveredSchema;
const dataset = (name: string, scoped = false) => ({
  name,
  source: name,
  tenant: scoped ? { kind: "required", column: "tenant_id" } : { kind: "not-required" },
  measures: [{ name: "count" }],
});
const contract = (scoped: string[] = []) =>
  ({
    datasets: ["tenants", "invoices", "events"].map((name) => dataset(name, scoped.includes(name))),
  }) as never;

describe("customer scoping in setup", () => {
  it("asks once when datasets share a customer column and some aren't scoped", () => {
    const finding = customerScopeFinding(schema, contract(), () => false)!;
    expect(finding).toMatchObject({
      kind: "customer-scope",
      column: "tenant_id",
      addressed: false,
      ask: {
        recommended: "Scope to each customer",
        options: ["Scope to each customer", "Leave as is"],
      },
    });
    expect(finding.fix!.request).toContain(
      "set_access with tenant_column tenant_id on tenants, invoices and events",
    );
  });

  it("covers only what's still unscoped, and nothing once all are", () => {
    expect(
      customerScopeFinding(schema, contract(["tenants"]), () => false)!.fix!.request,
    ).toContain("on invoices and events");
    expect(
      customerScopeFinding(schema, contract(["tenants", "invoices", "events"]), () => false),
    ).toBeNull();
  });

  it("counts as answered once Leave as is is recorded, and ignores a lone customer column", () => {
    expect(customerScopeFinding(schema, contract(), () => true)!.addressed).toBe(true);
    const single = { database: "d", tables: [schema.tables[0]] } as never;
    expect(
      customerScopeFinding(single, { datasets: [dataset("tenants")] } as never, () => false),
    ).toBeNull();
  });
});
