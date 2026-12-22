import { describe, expect, it, vi } from "vitest";
import { withEmbedOriginPolicy } from "./browser-access";

const origins = (listed: readonly string[] | null) => ({ get: vi.fn(async () => listed) });
const request = (method: string, origin?: string) =>
  new Request("https://orders-1.hypequery.app/embed/threads", {
    method,
    headers: origin ? { origin } : {},
  });

describe("end-user embed origin policy", () => {
  it("runs listed origins' requests with CORS headers", async () => {
    const handle = vi.fn(async () => new Response("ok"));
    const response = await withEmbedOriginPolicy(
      request("GET", "https://app.acme.com"),
      "orders-1",
      handle,
      origins(["https://app.acme.com"]),
    );
    expect(await response.text()).toBe("ok");
    expect(response.headers.get("access-control-allow-origin")).toBe("https://app.acme.com");
  });

  it("refuses unlisted origins without running the request", async () => {
    const handle = vi.fn(async () => new Response("ok"));
    const response = await withEmbedOriginPolicy(
      request("POST", "https://evil.example"),
      "orders-1",
      handle,
      origins(["https://app.acme.com"]),
    );
    expect(response.status).toBe(403);
    expect((await response.json()).error.code).toBe("HQ_CLOUD_EMBED_ORIGIN_NOT_ALLOWED");
    expect(handle).not.toHaveBeenCalled();
  });

  it("answers preflights without the list, and serves servers even when the list can't be read", async () => {
    const handle = vi.fn(async () => new Response("ok"));
    const failing = { get: vi.fn(async () => Promise.reject(new Error("db down"))) };
    const preflight = await withEmbedOriginPolicy(
      request("OPTIONS", "https://app.acme.com"),
      "orders-1",
      handle,
      failing,
    );
    expect(preflight.status).toBe(204);
    const server = await withEmbedOriginPolicy(request("GET"), "orders-1", handle, failing);
    expect(await server.text()).toBe("ok");
    expect(server.headers.get("access-control-allow-origin")).toBeNull();
    expect(failing.get).not.toHaveBeenCalled();
  });
});
