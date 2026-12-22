import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MCP_REQUIRED_SCOPE } from "@/lib/endpoints/mcp-scope";
import { GET } from "./route";

const METADATA_URL =
  "https://cloud.example.com/.well-known/oauth-protected-resource" + "/api/gateway/acme/mcp";
const params = Promise.resolve({ project: "acme" });

describe("MCP protected resource metadata route", () => {
  beforeEach(() => {
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("BETTER_AUTH_URL", "https://cloud.example.com");
  });

  afterEach(() => vi.unstubAllEnvs());

  it("describes the endpoint one path below it", async () => {
    const response = await GET(new Request(METADATA_URL), { params });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      resource: "https://cloud.example.com/api/gateway/acme/mcp",
      authorization_servers: ["https://cloud.example.com/api/auth"],
      scopes_supported: [MCP_REQUIRED_SCOPE],
      bearer_methods_supported: ["header"],
    });
  });

  it("answers a caller who has no credential yet", async () => {
    // Unauthenticated on purpose: a client reads this before it can
    // authenticate, which is the only reason publishing it helps.
    const response = await GET(new Request(METADATA_URL), { params });

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });

  it("names the resource from configuration, not the requested host", async () => {
    const response = await GET(
      new Request(METADATA_URL.replace("cloud.example.com", "forwarded.attacker.test")),
      { params },
    );

    // Otherwise a forwarded Host would point clients at another origin.
    expect((await response.json()).resource).toBe("https://cloud.example.com/api/gateway/acme/mcp");
  });

  it("is absent for a target that could never exist", async () => {
    const response = await GET(new Request(METADATA_URL), {
      params: Promise.resolve({ project: "Not A Project" }),
    });

    expect(response.status).toBe(404);
  });

  it("is absent when no canonical origin is configured", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "");

    expect((await GET(new Request(METADATA_URL), { params })).status).toBe(404);
  });
});
