import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/limits/limiter-store", () => ({ postgresGatewayLimiterStore: {} }));

import type { GatewayLimiterStore } from "@/lib/limits/limiter-store";
import {
  clientAddress,
  consumeCliAuthorizationStart,
  consumeDeviceLookup,
  consumeDeviceStart,
} from "./device-rate-limit";

function store(consumeRate: GatewayLimiterStore["consumeRate"]) {
  return { consumeRate } as unknown as GatewayLimiterStore;
}

describe("device sign-in rate limits", () => {
  it("keys lookups by user and starts by client address", async () => {
    const consumeRate = vi.fn<(input: { key: string }) => Promise<{ allowed: true }>>(async () => ({
      allowed: true,
    }));
    await consumeDeviceLookup("user-1", store(consumeRate));
    await consumeDeviceStart("198.51.100.7", store(consumeRate));
    await consumeCliAuthorizationStart("198.51.100.7", store(consumeRate));
    expect(consumeRate.mock.calls.map(([input]) => input.key)).toEqual([
      "cli-device:lookup:user:user-1",
      "cli-device:start:ip:198.51.100.7",
      "cli-authorize:start:ip:198.51.100.7",
    ]);
  });

  it("reports when to retry, in whole seconds", async () => {
    const limited = await consumeDeviceLookup(
      "user-1",
      store(async () => ({ allowed: false, retryAfterMs: 1_200 })),
    );
    expect(limited).toEqual({ allowed: false, retryAfterSeconds: 2 });
  });

  it("refuses when the store can't be reached", async () => {
    const limited = await consumeDeviceLookup(
      "user-1",
      store(async () => {
        throw new Error("down");
      }),
    );
    expect(limited.allowed).toBe(false);
  });

  it("takes the hop the proxy appended, not one the client sent", () => {
    expect(clientAddress(new Headers({ "x-forwarded-for": "10.0.0.1, 203.0.113.9" }))).toBe(
      "203.0.113.9",
    );
    expect(clientAddress(new Headers({ "x-real-ip": "203.0.113.5" }))).toBe("203.0.113.5");
    expect(clientAddress(new Headers())).toBe("unknown");
  });
});
