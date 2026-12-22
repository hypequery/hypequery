import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const drafts = vi.hoisted(() => ({ readDraftDeploymentContract: vi.fn() }));
vi.mock("@/lib/control-plane/drafts", () => drafts);

import { oauthAuthorizationServerIssuer } from "@/lib/mcp-oauth/metadata";
import { GET } from "./route";

const ORIGIN = "https://cloud.example.com";
const RESOURCE_PATH = "/api/gateway/acme/draft/d1/mcp";
const request = () => new Request(`${ORIGIN}/.well-known/oauth-protected-resource${RESOURCE_PATH}`);
const context = { params: Promise.resolve({ project: "acme", draftId: "d1" }) };

describe("draft MCP protected resource metadata route", () => {
  beforeEach(() => {
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("BETTER_AUTH_URL", ORIGIN);
    drafts.readDraftDeploymentContract.mockResolvedValue({});
  });
  afterEach(() => vi.unstubAllEnvs());

  it("names the authorization server by the issuer its own metadata gives", async () => {
    const response = await GET(request(), context);

    expect(response.status).toBe(200);
    // A client refuses metadata whose `issuer` isn't the one it was sent to (RFC 8414 §3.3).
    expect(await response.json()).toMatchObject({
      resource: `${ORIGIN}${RESOURCE_PATH}`,
      authorization_servers: [oauthAuthorizationServerIssuer()],
    });
    expect(oauthAuthorizationServerIssuer()).toBe(`${ORIGIN}/api/auth`);
  });

  it("is absent for a draft that doesn't exist", async () => {
    drafts.readDraftDeploymentContract.mockResolvedValue(undefined);

    expect((await GET(request(), context)).status).toBe(404);
  });
});
