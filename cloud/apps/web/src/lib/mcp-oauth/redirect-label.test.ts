import { describe, expect, it } from "vitest";

import { redirectLabel } from "./redirect-label";

describe("redirectLabel", () => {
  it.each([
    "http://localhost:63473/callback",
    "http://127.0.0.1:58817/callback",
    "http://[::1]:4000/callback",
  ])("names a loopback callback as this computer: %s", (uri) => {
    expect(redirectLabel(uri)).toBe("This computer (a local app)");
  });

  it("keeps the real host for anything that is not loopback", () => {
    expect(redirectLabel("https://claude.ai/api/mcp/auth_callback")).toBe("claude.ai");
    expect(redirectLabel("http://localhost.evil.example/callback")).toBe("localhost.evil.example");
    expect(redirectLabel("http://evil.example:3000/callback")).toBe("evil.example:3000");
  });

  it("does not call an https localhost a local app", () => {
    expect(redirectLabel("https://localhost:8443/callback")).toBe("localhost:8443");
  });

  it("falls back when the value is not a URL", () => {
    expect(redirectLabel("")).toBe("MCP client");
  });
});
