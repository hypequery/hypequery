import { describe, expect, it, vi } from "vitest";
import { embedOriginRefused, embedPreflight, embedRequestOrigin, withEmbedCors } from "./cors";

const APP = "https://cloud.hypequery.com";
const request = (origin?: string, headers: Record<string, string> = {}) =>
  new Request("https://orders-1.hypequery.app/embed/threads", {
    headers: { ...(origin ? { origin } : {}), ...headers },
  });
const listed = (...origins: string[]) => vi.fn(async () => origins);

describe("embed CORS", () => {
  it("tells servers, listed origins, the app itself and everyone else apart", async () => {
    const acme = listed("https://app.acme.com");
    expect(await embedRequestOrigin(request(), acme, APP)).toEqual({ kind: "none" });
    expect(acme).not.toHaveBeenCalled();
    expect(await embedRequestOrigin(request("https://app.acme.com"), acme, APP)).toEqual({
      kind: "allowed",
      origin: "https://app.acme.com",
    });
    expect(await embedRequestOrigin(request(APP), listed(), APP)).toEqual({
      kind: "allowed",
      origin: APP,
    });
    expect(await embedRequestOrigin(request("https://evil.example"), acme, APP)).toEqual({
      kind: "refused",
      origin: "https://evil.example",
    });
    expect(await embedRequestOrigin(request("null"), acme, APP)).toEqual({
      kind: "refused",
      origin: null,
    });
    // Without a configured app origin, nothing is implicitly allowed.
    expect((await embedRequestOrigin(request(APP), listed(), undefined)).kind).toBe("refused");
  });

  it("answers preflights for well-formed origins, reflecting only allowed headers", () => {
    const response = embedPreflight(
      request("https://evil.example", {
        "access-control-request-headers": "Authorization, traceparent, X-Evil, content-type",
      }),
    );
    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-origin")).toBe("https://evil.example");
    expect(response.headers.get("access-control-allow-headers")).toBe(
      "authorization, content-type, traceparent",
    );
    expect(response.headers.get("access-control-allow-credentials")).toBeNull();
    expect(response.headers.get("vary")).toContain("Access-Control-Request-Headers");
    expect(embedPreflight(request("null")).status).toBe(403);
  });

  it("lets typed React clients send their schema hash and a customer", () => {
    const response = embedPreflight(
      request("https://app.acme.com", {
        "access-control-request-headers":
          "authorization, content-type, x-hypequery-client-schema, x-hypequery-tenant-id",
      }),
    );
    expect(response.headers.get("access-control-allow-headers")).toBe(
      "authorization, content-type, x-hypequery-client-schema, x-hypequery-tenant-id",
    );
  });

  it("makes a refusal readable by the refused origin, so the SDK can show why", async () => {
    const refused = embedOriginRefused("https://evil.example");
    expect(refused.status).toBe(403);
    expect(refused.headers.get("access-control-allow-origin")).toBe("https://evil.example");
    expect((await refused.json()).error.code).toBe("HQ_CLOUD_EMBED_ORIGIN_NOT_ALLOWED");
    expect(embedOriginRefused(null).headers.get("access-control-allow-origin")).toBeNull();
  });

  it("makes a streamed response readable by the allowed origin", async () => {
    const response = withEmbedCors(
      new Response("line\n", { status: 201, headers: { "Content-Type": "application/x-ndjson" } }),
      "https://app.acme.com",
    );
    expect(response.status).toBe(201);
    expect(response.headers.get("access-control-allow-origin")).toBe("https://app.acme.com");
    expect(response.headers.get("vary")).toContain("Origin");
    expect(response.headers.get("content-type")).toBe("application/x-ndjson");
    expect(await response.text()).toBe("line\n");
  });
});
