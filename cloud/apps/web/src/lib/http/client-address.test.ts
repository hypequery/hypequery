import { describe, expect, it } from "vitest";

import { clientAddress } from "./client-address";

const forwarded = (value: string) => new Headers({ "x-forwarded-for": value });

describe("clientAddress", () => {
  it("takes Vercel's own header on Vercel only", () => {
    const headers = new Headers({
      "x-vercel-forwarded-for": "203.0.113.9",
      "x-forwarded-for": "198.51.100.1",
    });
    expect(clientAddress(headers, { VERCEL: "1" })).toBe("203.0.113.9");
    // Off Vercel anyone can send that header.
    expect(clientAddress(headers, {})).toBe("198.51.100.1");
  });

  it("takes the last hop by default, never one the client chose", () => {
    expect(clientAddress(forwarded("10.0.0.1, 203.0.113.9"), {})).toBe("203.0.113.9");
    expect(clientAddress(new Headers({ "x-real-ip": "203.0.113.5" }), {})).toBe("203.0.113.5");
    expect(clientAddress(new Headers(), {})).toBe("unknown");
  });

  it("skips the load balancer's own hop behind Google's load balancer", () => {
    const environment = { HYPEQUERY_TRUSTED_PROXY_HOPS: "1" };
    // A spoofed first hop, then the client and the load balancer the LB appended.
    expect(clientAddress(forwarded("1.2.3.4, 203.0.113.9, 34.120.0.1"), environment)).toBe(
      "203.0.113.9",
    );
    // Fewer hops than the proxies append: no address, one shared bucket.
    expect(clientAddress(forwarded("34.120.0.1"), environment)).toBe("unknown");
    expect(clientAddress(new Headers({ "x-real-ip": "203.0.113.5" }), environment)).toBe("unknown");
  });

  it("refuses an implausibly long address", () => {
    expect(clientAddress(forwarded("a".repeat(65)), {})).toBe("unknown");
  });
});
