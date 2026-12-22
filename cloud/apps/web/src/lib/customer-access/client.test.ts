import { afterEach, describe, expect, it, vi } from "vitest";
import { customerAccessApi } from "./client";

afterEach(() => vi.unstubAllGlobals());

function stub(response: () => Response) {
  const fetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () =>
    response(),
  );
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

describe("customerAccessApi tenant MCP and limits", () => {
  it("ends one customer's connections by its key", async () => {
    const fetch = stub(() => Response.json({ revoked: 2 }));
    await customerAccessApi.revokeTenantMcpGrants("acme:eu");
    expect(fetch.mock.calls[0]![0]).toBe("/api/embed/mcp-grants?tenantKey=acme%3Aeu");
    expect(fetch.mock.calls[0]![1]!.method).toBe("DELETE");
  });

  it("keeps the sections' fallback for a failure without an error", async () => {
    stub(() => new Response("", { status: 500 }));
    await expect(customerAccessApi.tenantLimits()).rejects.toThrow("Something went wrong.");
  });
});
