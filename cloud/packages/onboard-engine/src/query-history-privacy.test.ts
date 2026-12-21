import { describe, expect, it } from "vitest";
import type { DiscoveredSchema } from "./introspection";
import { privateQueryShape, QUERY_HISTORY_PRIVACY_LIMITS } from "./query-history-privacy";

const schema: DiscoveredSchema = {
  database: "analytics",
  truncated: false,
  tables: [
    {
      name: "orders",
      supported: true,
      comment: "",
      columns: ["id", "amount", "status", "email", "api_token"].map((name) => ({
        name,
        type: "String",
        supported: true,
        comment: "",
      })),
    },
    {
      name: "customers",
      supported: true,
      comment: "",
      columns: [{ name: "id", type: "String", supported: true, comment: "" }],
    },
  ],
};

describe("Q5 history privacy boundary", () => {
  it("keeps only a known shape and stable hash independent of literals and comments", () => {
    const first = privateQueryShape(
      "SELECT sum(amount) FROM analytics.orders WHERE status = 'paid' AND id > 123 -- internal note\n",
      schema,
    );
    const second = privateQueryShape(
      "SELECT SUM(amount) FROM analytics.orders WHERE status = 'draft' AND id > 456",
      schema,
    );
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(first.observation).toEqual(second.observation);
    expect(first.observation.shape).toBe(
      "SELECT SUM ( `amount` ) FROM `analytics` . `orders` WHERE `status` = ? AND `id` > ?",
    );
    const output = JSON.stringify(first);
    for (const privateText of ["paid", "123", "internal note", "query:"])
      expect(output).not.toContain(privateText);
  });
  it("normalizes arbitrary aliases and strips escaped strings rather than retaining query text", () => {
    const result = privateQueryShape(
      "SELECT o.id AS custom_label FROM orders AS o WHERE o.status = 'it\\'s done'",
      schema,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.observation.shape).toContain("`alias_2` . `id` AS `alias_1`");
    expect(JSON.stringify(result)).not.toContain("custom_label");
    expect(JSON.stringify(result)).not.toContain("done");
  });
  it.each([
    "SELECT id FROM orders WHERE email = 'person@example.com'",
    "SELECT id FROM orders /* person@example.com */",
    "SELECT id FROM orders WHERE id = '+44 7700 900123'",
    "SELECT id FROM orders WHERE id = '4111111111111111'",
    "SELECT id FROM orders WHERE id = '192.0.2.1'",
    "SELECT id FROM orders WHERE id = 'eyJhbGciOiJub25lIn0.eyJzdWIiOiIxIn0.signature'",
    "SELECT id FROM orders WHERE id = 'sk_live_1234567890abcdef1234'",
    "SELECT id FROM orders WHERE status = 'person\\x40example.com'",
    'SELECT id FROM orders WHERE status = \'{"email":"someone@example.com"}\'',
  ])("drops an entire personal-data query before producing any storable object: %s", (sql) => {
    expect(privateQueryShape(sql, schema)).toEqual({ ok: false, reason: "personal-data" });
  });
  it.each([
    "SELECT unknown_customer_name FROM orders",
    "SELECT `private identifier` FROM orders",
    "SELECT 'unterminated FROM orders",
    "SELECT $$private value$$ FROM orders",
    "SELECT id FROM orders; SELECT id FROM customers",
    "INSERT INTO orders VALUES ('private')",
    "SELECT id FROM orders /* unclosed",
    "SELECT id FROM orders /* nested /* comment */ */",
  ])("refuses unsupported input without returning the text: %s", (sql) => {
    expect(privateQueryShape(sql, schema)).toEqual({ ok: false, reason: "unsupported-syntax" });
  });
  it("caps input work and output without retaining truncated SQL", () => {
    expect(
      privateQueryShape("x".repeat(QUERY_HISTORY_PRIVACY_LIMITS.queryBytes + 1), schema),
    ).toEqual({ ok: false, reason: "budget" });
    expect(privateQueryShape(`SELECT ${"id,".repeat(2001)} id FROM orders`, schema).ok).toBe(false);
  });
  it("allows only explicitly known small nonpersonal dictionary values, respecting sample consent", () => {
    const sql = "SELECT id FROM orders WHERE status = 'paid'";
    expect(privateQueryShape(sql, schema).ok).toBe(true);
    const options = {
      dictionaries: [{ table: "orders", column: "status", values: ["paid", "draft"] }],
    };
    const allowed = privateQueryShape(sql, schema, options);
    expect(allowed.ok && allowed.observation.dictionary).toEqual([
      { table: "orders", column: "status", value: "paid" },
    ]);
    for (const samplePolicy of [
      { mode: "none" as const, overrides: [] },
      { mode: "all" as const, overrides: [{ table: "orders", column: "status", send: false }] },
    ]) {
      const result = privateQueryShape(sql, schema, { ...options, samplePolicy });
      expect(result.ok && result.observation.dictionary).toEqual([]);
    }
    const unknown = privateQueryShape(sql, schema, {
      dictionaries: [{ ...options.dictionaries[0]!, values: ["other"] }],
    });
    expect(unknown.ok && unknown.observation.dictionary).toEqual([]);
    const sensitive = privateQueryShape("SELECT id FROM orders WHERE api_token = 'short'", schema, {
      dictionaries: [{ table: "orders", column: "api_token", values: ["short"] }],
    });
    expect(sensitive.ok && sensitive.observation.dictionary).toEqual([]);
  });
  it("does not treat a string literal naming a column as an observed column predicate", () => {
    const result = privateQueryShape("SELECT id FROM orders WHERE 'status' = 'paid'", schema, {
      dictionaries: [{ table: "orders", column: "status", values: ["paid"] }],
    });
    expect(result.ok && result.observation.dictionary).toEqual([]);
  });
  it("does not infer which side of an ambiguous join supplied a dictionary literal", () => {
    const result = privateQueryShape(
      "SELECT orders.id FROM orders JOIN customers ON orders.id = customers.id WHERE status = 'paid'",
      schema,
      { dictionaries: [{ table: "orders", column: "status", values: ["paid"] }] },
    );
    expect(result.ok && result.observation.dictionary).toEqual([]);
  });
});
