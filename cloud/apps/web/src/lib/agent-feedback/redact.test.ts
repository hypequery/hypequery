import { describe, expect, it } from "vitest";

import { redactOptional, redactSecrets } from "./redact";

describe("redactSecrets", () => {
  it.each([
    ["management token", "used hqmt_v1_AbCdEf0123456789xyz to call /v1", "hqmt_v1_"],
    ["embed token", "token hqemb_v1_abcdefABCDEF012345.sig", "hqemb_v1_"],
    ["tenant MCP token", "Authorization failed for hqmcu_9f8e7d6c5b4a39281", "hqmcu_"],
    ["connector token", "hqmcp_0123456789abcdef", "hqmcp_"],
    ["deploy key", "HYPEQUERY_DEPLOY_KEY=hqdp_v1_ab12cd34ef56", "hqdp_v1_"],
    ["API key", "x-api-key: hqgw_v1_0123456789abcdef", "hqgw_v1_"],
    ["bearer header", "Authorization: Bearer abc.def-123_456~xyz", "abc.def-123"],
    [
      "JWT",
      "the token eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJhdXRoMHxhbm4ifQ.c2lnbmF0dXJl was refused",
      "eyJhbGciOiJSUzI1NiJ9",
    ],
    ["ClickHouse DSN", "clickhouse://default:s3cretPass@ch.example.com:8443/db", "s3cretPass"],
    ["https credentials", "https://reader:hunter2@ch.acme.io:8443", "hunter2"],
    ["Postgres URL", "postgres://app:pa55word@db.internal:5432/app", "pa55word"],
    ["DSN password with a slash", "clickhouse://default:ab/cd9X@ch.example.com:8443/db", "cd9X"],
    ["DSN password with an @", "postgres://app:p@ss9word@db.internal/app", "ss9word"],
    ["email in a SQL literal", "WHERE customer_email = 'ann@northwind.test'", "ann@northwind"],
    ["password pair", "host=ch.example.com password=Tr0ub4dor user=default", "Tr0ub4dor"],
    ["JSON password", '{"user":"default","password":"correct horse"}', "correct horse"],
    ["query string", "https://ch.example.com/?user=a&password=s3cr3t&database=x", "s3cr3t"],
    ["Anthropic key", "ANTHROPIC_API_KEY sk-ant-api03-abcdefghijklmnop", "sk-ant-api03"],
    ["Resend key", "re_AbCdEfGh12345678ijkl", "re_AbCdEfGh"],
    ["AWS key", "AKIAABCDEFGHIJKLMNOP", "AKIAABCDEFGHIJKLMNOP"],
    ["opaque secret", `value ${"a1".repeat(24)} leaked`, "a1a1a1a1a1"],
  ])("strips a %s", (_name, input, secret) => {
    const output = redactSecrets(input);
    expect(output).not.toContain(secret);
    expect(output).toContain("[redacted:");
  });

  it("keeps the shape around what it removed", () => {
    expect(redactSecrets("clickhouse://default:pw@host:8443/db")).toBe(
      "clickhouse://[redacted:credentials]host:8443/db",
    );
    expect(redactSecrets("Authorization: Bearer abc123def456")).toBe(
      "Authorization: Bearer [redacted:token]",
    );
    expect(redactSecrets("password=hunter2 then")).toBe("password=[redacted:secret] then");
  });

  it("strips literal filter values from pasted query JSON", () => {
    const output = redactSecrets(
      '{"filters":[{"dimension":"customer_email","operator":"eq","value":"ann@northwind.test"},{"dimension":"region","operator":"in","values":["EU","US"]}]}',
    );
    expect(output).not.toContain("ann@northwind.test");
    expect(output).not.toContain('"EU"');
    expect(output).toContain('"dimension":"customer_email"');
  });

  it("strips filter values that are nested, or in JavaScript rather than JSON", () => {
    expect(
      redactSecrets(
        '{"dimension":"email","operator":"between","values":[["ann@northwind.test"],["bob@northwind.test"]]} then',
      ),
    ).toBe('{"dimension":"email","operator":"between","values":[redacted:filter-value]} then');
    expect(
      redactSecrets('{"dimension":"email","operator":"eq","value":{"eq":"ann@northwind.test"}}'),
    ).toBe('{"dimension":"email","operator":"eq","value":[redacted:filter-value]}');
    expect(redactSecrets("filters: [{ dimension: 'email', value: 'ann@northwind.test' }]")).toBe(
      "filters: [{ dimension: 'email', value: [redacted:filter-value] }]",
    );
    // An array that never closes is removed to the end rather than half kept.
    expect(redactSecrets('values: ["EU", "US" and then')).toBe("values: [redacted:filter-value]");
    expect(redactSecrets("the value: isn't what I expected")).toBe(
      "the value: isn't what I expected",
    );
  });

  it("keeps the host of a URL with a port, and package versions", () => {
    const text = "GET https://ch.example.com:8443/play?database=x with @hypequery/mcp@0.29.0";
    expect(redactSecrets(text)).toBe(text);
    expect(redactSecrets("https://ch.example.com:8443/play?user=ann@northwind.test")).toBe(
      "https://ch.example.com:8443/play?user=[redacted:email]",
    );
  });

  it("leaves ordinary prose, identifiers and paths alone", () => {
    const prose =
      "query_dataset on orders refused grain=month for dimension created_at; bearer authentication worked. See apps/web/src/lib/agent-feedback/redact.ts and request 3f2a1c9e-1b2d-4c3e-8f9a-0b1c2d3e4f5a. Database hq_feedback, error HQ_CLOUD_TENANT_REQUIRED.";
    expect(redactSecrets(prose)).toBe(prose);
  });

  it("treats empty optional fields as absent", () => {
    expect(redactOptional(undefined)).toBeNull();
    expect(redactOptional("   ")).toBeNull();
    expect(redactOptional(" token=abc ")).toBe("token=[redacted:secret]");
  });
});
