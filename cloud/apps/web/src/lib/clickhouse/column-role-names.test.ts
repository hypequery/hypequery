import { describe, expect, it } from "vitest";
import type { ProtocolDeploymentContract } from "@hypequery/protocol";
import type { DiscoveredTable } from "@hypequery/onboard-engine/introspection";
import { columnRoleHints } from "@hypequery/onboard-engine/column-semantics";
import { setupTables } from "@/lib/semantic-draft/setup/setup";

const column = (name: string, type: string) => ({ name, type, supported: true, comment: "" });
const roles = (table: DiscoveredTable) =>
  Object.fromEntries(
    columnRoleHints(table, { datasets: [] } as unknown as ProtocolDeploymentContract).map(
      (hint) => [hint.column, hint.candidates.map((candidate) => candidate.role)],
    ),
  );

describe("column roles from names", () => {
  const users: DiscoveredTable = {
    name: "users",
    supported: true,
    comment: "",
    columns: [
      column("user_id", "UInt64"),
      column("tenant_id", "UUID"),
      column("event_name", "LowCardinality(String)"),
      column("display_name", "String"),
      column("email", "String"),
      column("seats", "UInt32"),
    ],
  };
  it("treats ids and labels as keys and categories, not personal data", () => {
    const hints = roles(users);
    expect(hints.user_id).not.toContain("sensitive-or-unstructured");
    expect(hints.tenant_id).not.toContain("sensitive-or-unstructured");
    expect(hints.event_name).not.toContain("sensitive-or-unstructured");
    expect(hints.display_name).toContain("sensitive-or-unstructured");
    expect(hints.email).toContain("sensitive-or-unstructured");
  });
  it("never suggests an id is an amount", () => {
    const hints = roles(users);
    expect(hints.user_id).not.toContain("possible-amount");
    expect(hints.seats).toContain("possible-amount");
  });
  it("only calls a table central when it has a number that isn't an id", () => {
    const tables = setupTables({
      database: "db",
      truncated: false,
      tables: [
        {
          name: "lookups",
          supported: true,
          comment: "",
          columns: [column("id", "UInt64"), column("created_at", "DateTime")],
        },
        {
          name: "orders",
          supported: true,
          comment: "",
          columns: [
            column("id", "UInt64"),
            column("amount", "Decimal(18,2)"),
            column("created_at", "DateTime"),
          ],
        },
      ],
    });
    expect(Object.fromEntries(tables.map((table) => [table.name, table.central]))).toEqual({
      lookups: false,
      orders: true,
    });
  });
});
