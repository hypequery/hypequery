import { describe, expect, it, vi } from "vitest";

const readDraft = vi.hoisted(() => vi.fn());
vi.mock("@/lib/control-plane/drafts", () => ({ readDraftDeploymentContract: readDraft }));

import { parseMcpResource, resolveMcpResource } from "./resource";

const ORIGIN = "https://app.hypequery.com";

describe("parseMcpResource", () => {
  it("names the project of a hosted MCP endpoint on this origin", () => {
    expect(parseMcpResource(`${ORIGIN}/api/gateway/acme:analytics/mcp`, ORIGIN)).toEqual({
      resource: `${ORIGIN}/api/gateway/acme:analytics/mcp`,
      target: { project: "acme:analytics", environment: "production" },
    });
  });

  it("refuses a resource URL that still carries an environment segment", () => {
    expect(
      parseMcpResource(`${ORIGIN}/api/gateway/acme:analytics/production/mcp`, ORIGIN),
    ).toBeNull();
  });

  it("resolves a draft OAuth resource to its project and refuses a deleted draft", async () => {
    const id = "11111111-1111-4111-8111-111111111111";
    const resource = `${ORIGIN}/api/gateway/acme:analytics/draft/${id}/mcp`;
    const target = { project: "acme:analytics", environment: "production" };
    readDraft.mockResolvedValue({ target });
    expect(await resolveMcpResource(resource, ORIGIN)).toEqual({ resource, target });
    expect(readDraft).toHaveBeenCalledWith("acme:analytics", id);
    readDraft.mockResolvedValue(undefined);
    expect(await resolveMcpResource(resource, ORIGIN)).toBeNull();
  });

  it("refuses another origin, another path, a query or a fragment", () => {
    const path = "/api/gateway/acme:analytics/mcp";
    expect(parseMcpResource(`https://evil.example${path}`, ORIGIN)).toBeNull();
    expect(parseMcpResource(`${ORIGIN}/api/gateway/acme:analytics/execute`, ORIGIN)).toBeNull();
    expect(parseMcpResource(`${ORIGIN}${path}?x=1`, ORIGIN)).toBeNull();
    expect(parseMcpResource(`${ORIGIN}${path}#x`, ORIGIN)).toBeNull();
    expect(parseMcpResource("not a url", ORIGIN)).toBeNull();
  });

  it("refuses a target the protocol would never accept", () => {
    expect(parseMcpResource(`${ORIGIN}/api/gateway/%00/mcp`, ORIGIN)).toBeNull();
  });

  it("resolves only the exact registered customer host", async () => {
    const lookup = async (slug: string) =>
      slug === "orders-123" ? { project: "acme:analytics", environment: "production" } : null;
    expect(
      await resolveMcpResource("https://orders-123.hypequery.app/mcp", ORIGIN, lookup),
    ).toEqual({
      resource: "https://orders-123.hypequery.app/mcp",
      target: { project: "acme:analytics", environment: "production" },
    });
    expect(
      await resolveMcpResource("https://orders-123.hypequery.app:444/mcp", ORIGIN, lookup),
    ).toBeNull();
    expect(await resolveMcpResource("https://other.hypequery.app/mcp", ORIGIN, lookup)).toBeNull();
    expect(
      await resolveMcpResource(
        "https://orders-123.hypequery.app/api/gateway/a/b/mcp",
        ORIGIN,
        lookup,
      ),
    ).toBeNull();
  });
});
