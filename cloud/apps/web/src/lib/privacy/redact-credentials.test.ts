import { describe, expect, it } from "vitest";

import { redactCredentials, redactedError, withoutCredentials } from "./redact-credentials";

const SECRET = "hunter2-Secret!";

describe("credential redaction (0014 §5)", () => {
  it("removes the password from URLs and keeps the host", () => {
    expect(redactCredentials("connect https://default:pa55@ch.example.com:8443/?x=1 failed")).toBe(
      "connect https://default:[redacted password]@ch.example.com:8443/?x=1 failed",
    );
  });

  it("removes userinfo without a password from URLs", () => {
    expect(redactCredentials("connect https://s3cr3t-token@ch.example.com failed")).toBe(
      "connect https://[redacted]@ch.example.com failed",
    );
  });

  it("removes secret-looking pairs and authorization headers", () => {
    expect(
      redactCredentials(
        'password=abc123 token: "t0k3n" Authorization: Basic ZGVmYXVsdDpzZWNyZXQ= X-ClickHouse-Key=k3y',
      ),
    ).toBe(
      "password=[redacted password] token: [redacted] Authorization: Basic [redacted] X-ClickHouse-Key=[redacted]",
    );
  });

  it("removes a known secret wherever it appears, raw or URL-encoded", () => {
    const text = `Auth failed for ${SECRET} (${encodeURIComponent(SECRET)})`;
    expect(redactCredentials(text, [SECRET])).toBe("Auth failed for [redacted] ([redacted])");
  });

  it("leaves text without credentials alone", () => {
    const text = "Code: 60. DB::Exception: Table hq.orders does not exist.";
    expect(redactCredentials(text, [""])).toBe(text);
  });

  it("redacts an error's message and stack for logging", () => {
    const logged = redactedError(new TypeError(`bad password=${SECRET}`), [SECRET]);
    expect(logged.name).toBe("TypeError");
    expect(JSON.stringify(logged)).not.toContain(SECRET);
  });

  it("rethrows the same error, redacted", async () => {
    class ClickHouseError extends Error {}
    const failure = withoutCredentials([SECRET], async () => {
      throw new ClickHouseError(`Authentication failed: ${SECRET} is wrong`);
    });
    await expect(failure).rejects.toBeInstanceOf(ClickHouseError);
    await expect(failure).rejects.toThrow("Authentication failed: [redacted] is wrong");
  });
});
