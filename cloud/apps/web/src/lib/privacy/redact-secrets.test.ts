import { describe, expect, it } from "vitest";
import { redactSecrets } from "./redact-secrets";

describe("redactSecrets", () => {
  it("replaces hypequery keys, JWTs and provider keys", () => {
    const gateway = `hqgw_v1_${"a".repeat(43)}`;
    const jwt =
      "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";
    const result = redactSecrets(
      `My key is ${gateway}, token ${jwt}, Anthropic sk-ant-api03-${"b".repeat(24)} and AKIAIOSFODNN7EXAMPLE.`,
    );
    expect(result.text).toBe(
      "My key is [redacted hypequery key], token [redacted token], Anthropic [redacted API key] and [redacted access key].",
    );
    expect(result.kinds).toEqual(["hypequery key", "token", "API key", "access key"]);
  });

  it("keeps the label and removes only a password's value", () => {
    expect(redactSecrets("password: hunter2, user default").text).toBe(
      "password: [redacted password], user default",
    );
    expect(redactSecrets('api_key="abc def"').text).toBe("api_key=[redacted password]");
    expect(redactSecrets("clickhouse-client --password s3cret --host x").text).toBe(
      "clickhouse-client --password [redacted password] --host x",
    );
    expect(redactSecrets("connect to https://default:s3cret@abc.clickhouse.cloud:8443").text).toBe(
      "connect to https://default:[redacted password]@abc.clickhouse.cloud:8443",
    );
  });

  it("removes a pasted private key whole", () => {
    const pem =
      "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBg\nkqhkiG9w0B\n-----END PRIVATE KEY-----";
    expect(redactSecrets(`here:\n${pem}\nthanks`).text).toBe(
      "here:\n[redacted private key]\nthanks",
    );
  });

  it("leaves ordinary questions, table names and column names alone", () => {
    for (const text of [
      "What is revenue by carrier last month?",
      "Does hq_retail.orders join to crm.accounts on account_id?",
      "Which users changed their password column last week?",
      "Count tokens per task-runner, by day",
    ]) {
      expect(redactSecrets(text)).toEqual({ text, kinds: [] });
    }
  });
});
