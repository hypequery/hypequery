import { describe, expect, it, vi } from "vitest";

vi.mock("@/db", () => ({ db: {} }));

import type { GatewayLimiterStore } from "@/lib/limits/limiter-store";
import { discoverCompanies, normalizeCompanyQuery } from "./discovery";
import { admitDiscoveryRequest } from "./discovery-limit";
import { handleCustomerDiscovery, handleCustomerSignInStart } from "./http";

const northwind = {
  id: "00000000-0000-4000-8000-000000000001",
  displayName: "Acme Analytics",
  host: "acme-analytics.hypequery.app",
};

describe("company discovery", () => {
  it("routes a work email by its domain", async () => {
    const byDomain = vi.fn(async () => [northwind]);
    expect(await discoverCompanies({ email: "ann@Northwind.com" }, { byDomain })).toEqual({
      companies: [northwind],
      hint: null,
    });
    expect(byDomain).toHaveBeenCalledWith("northwind.com");
  });

  it("never looks up a webmail domain, and asks for a work email", async () => {
    const byDomain = vi.fn(async () => [northwind]);
    expect(await discoverCompanies({ email: "ann@gmail.com" }, { byDomain })).toEqual({
      companies: [],
      hint: "public-email",
    });
    expect(byDomain).not.toHaveBeenCalled();
  });

  it("answers an unlisted company exactly as one that doesn't exist", async () => {
    // The finders only ever see listed companies, so both are an empty list.
    const byName = vi.fn(async () => []);
    const unlisted = await discoverCompanies({ name: "Unlisted Co" }, { byName });
    const missing = await discoverCompanies({ name: "No Such Company" }, { byName });
    expect(unlisted).toEqual(missing);
    expect(unlisted).toEqual({ companies: [], hint: null });
  });

  it("searches names of three characters or more, normalised", async () => {
    const byName = vi.fn(async () => [northwind]);
    expect(await discoverCompanies({ name: " a " }, { byName })).toEqual({
      companies: [],
      hint: "too-short",
    });
    expect(byName).not.toHaveBeenCalled();
    await discoverCompanies({ name: "  ACME   Ana " }, { byName });
    expect(byName).toHaveBeenCalledWith("acme ana");
    expect(normalizeCompanyQuery("Acme\tAnalytics")).toBe("acme analytics");
  });
});

function memoryStore(): GatewayLimiterStore & { readonly keys: string[] } {
  const tat = new Map<string, number>();
  const keys: string[] = [];
  return {
    keys,
    async consumeRate({ key, emissionMs, toleranceMs, now }) {
      keys.push(key);
      const at = now.getTime();
      const next = Math.max(tat.get(key) ?? at, at) + emissionMs;
      if (next - at - emissionMs > toleranceMs) {
        return { allowed: false, retryAfterMs: next - at - emissionMs - toleranceMs };
      }
      tat.set(key, next);
      return { allowed: true };
    },
    async refundRate() {},
    async acquireLease() {
      return true;
    },
    async releaseLease() {},
    async consumeQuota() {
      return true;
    },
    async refundQuota() {},
    async sweep() {},
  };
}

describe("discovery rate limit", () => {
  const now = () => new Date("2026-11-13T10:00:00Z");

  it("admits a burst of ten per address, then refuses with a retry time", async () => {
    const store = memoryStore();
    const headers = new Headers({ "x-forwarded-for": "203.0.113.7, 10.0.0.1" });
    for (let index = 0; index < 10; index += 1) {
      expect(await admitDiscoveryRequest(headers, { store, now })).toEqual({ allowed: true });
    }
    expect(await admitDiscoveryRequest(headers, { store, now })).toEqual({
      allowed: false,
      retryAfterSeconds: 2,
    });
    // Another address has its own bucket; the address itself is never a key.
    expect(
      await admitDiscoveryRequest(new Headers({ "x-forwarded-for": "198.51.100.1" }), {
        store,
        now,
      }),
    ).toEqual({ allowed: true });
    expect(store.keys.join(" ")).not.toContain("203.0.113.7");
  });

  it("counts starting a sign-in apart from discovery, per address and overall", async () => {
    const store = memoryStore();
    const headers = new Headers({ "x-forwarded-for": "203.0.113.7" });
    for (let index = 0; index < 10; index += 1) {
      await admitDiscoveryRequest(headers, { store, now });
    }
    // Discovery is spent for this address; starting a sign-in is not.
    expect((await admitDiscoveryRequest(headers, { store, now })).allowed).toBe(false);
    expect(await admitDiscoveryRequest(headers, { store, now, step: "start" })).toEqual({
      allowed: true,
    });
    const discover = store.keys.filter((key) => key.startsWith("customer-discovery:"));
    const start = store.keys.filter((key) => key.startsWith("customer-sign-in-start:"));
    expect(new Set(start)).toEqual(
      new Set([start.find((key) => key.includes(":client:")), "customer-sign-in-start:all"]),
    );
    expect(discover).toContain("customer-discovery:all");
    expect(store.keys).toHaveLength(discover.length + start.length);
    expect(start.some((key) => discover.includes(key))).toBe(false);
  });

  it("refuses when the shared buckets can't be reached", async () => {
    const store = {
      ...memoryStore(),
      consumeRate: vi.fn(async () => Promise.reject(new Error("down"))),
    };
    expect(await admitDiscoveryRequest(new Headers(), { store, now })).toEqual({
      allowed: false,
      retryAfterSeconds: 5,
    });
  });
});

describe("POST /api/oauth/customer/discover", () => {
  const request = (body: unknown, origin = "http://localhost:3000") =>
    new Request("http://localhost:3000/api/oauth/customer/discover", {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  it("answers 429 with Retry-After once the caller is over its rate", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "http://localhost:3000");
    const response = await handleCustomerDiscovery(request({ name: "Acme" }), {
      admit: async () => ({ allowed: false, retryAfterSeconds: 7 }),
    });
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("7");
  });

  it("admits each route against its own step's buckets", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "http://localhost:3000");
    const steps: unknown[] = [];
    const admit = async (_headers: Headers, options?: { step?: string }) => {
      steps.push(options?.step);
      return { allowed: false as const, retryAfterSeconds: 1 };
    };
    await handleCustomerDiscovery(request({ name: "Acme" }), { admit });
    await handleCustomerSignInStart(request({ oauthQuery: "x", company: "y" }), { admit });
    expect(steps).toEqual(["discover", "start"]);
  });

  it("refuses another site's page, and malformed queries", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "http://localhost:3000");
    const admit = async () => ({ allowed: true as const });
    expect(
      (await handleCustomerDiscovery(request({ name: "Acme" }, "https://evil.example"), { admit }))
        .status,
    ).toBe(403);
    expect(
      (await handleCustomerDiscovery(request({ name: "Acme", email: "x" }), { admit })).status,
    ).toBe(400);
    const ok = await handleCustomerDiscovery(request({ name: "Acme" }), {
      admit,
      byName: async () => [northwind],
    });
    expect(await ok.json()).toEqual({ companies: [northwind], hint: null });
  });
});
