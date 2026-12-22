import { postgresGatewayLimiterStore, type GatewayLimiterStore } from "@/lib/limits/limiter-store";

/**
 * Rate limits for CLI sign-in, on the gateway's shared rate buckets.
 * User-code lookups are limited per signed-in user, so guessing codes is
 * slower than the codes expire. Starting a sign-in is limited per client
 * address, so an anonymous caller can't fill the table.
 */

const LOOKUP = { emissionMs: 6_000, toleranceMs: 30_000 } as const; // 10/min, burst of 6
const START = { emissionMs: 6_000, toleranceMs: 60_000 } as const; // 10/min, burst of 11

export type DeviceRateLimit =
  { readonly allowed: true } | { readonly allowed: false; readonly retryAfterSeconds: number };

async function consume(
  key: string,
  limits: { readonly emissionMs: number; readonly toleranceMs: number },
  store: GatewayLimiterStore,
  now: Date,
): Promise<DeviceRateLimit> {
  try {
    const result = await store.consumeRate({ key, ...limits, now });
    return result.allowed
      ? { allowed: true }
      : { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(result.retryAfterMs / 1_000)) };
  } catch {
    // Unreachable store: refuse rather than allow unmetered guessing.
    return { allowed: false, retryAfterSeconds: Math.ceil(limits.emissionMs / 1_000) };
  }
}

/** One user-code lookup (opening the approval page with a code, approving, denying). */
export function consumeDeviceLookup(
  userId: string,
  store: GatewayLimiterStore = postgresGatewayLimiterStore,
  now = new Date(),
) {
  return consume(`cli-device:lookup:user:${userId}`, LOOKUP, store, now);
}

/** One `POST /api/cli/device/code` from a client address. */
export function consumeDeviceStart(
  clientAddress: string,
  store: GatewayLimiterStore = postgresGatewayLimiterStore,
  now = new Date(),
) {
  return consume(`cli-device:start:ip:${clientAddress}`, START, store, now);
}

/** One signed-out `/cli/authorize` visit from a client address, which parks a request. */
export function consumeCliAuthorizationStart(
  clientAddress: string,
  store: GatewayLimiterStore = postgresGatewayLimiterStore,
  now = new Date(),
) {
  return consume(`cli-authorize:start:ip:${clientAddress}`, START, store, now);
}

export { clientAddress } from "@/lib/http/client-address";
