import { createHash } from "node:crypto";

import { clientAddress } from "@/lib/http/client-address";

import type { GatewayLimiterStore } from "@/lib/limits/limiter-store";

/**
 * Company discovery and app sign-ins are unauthenticated, so each
 * client address gets a small sustained rate with a short burst, and all of
 * them together a ceiling. Kept in the gateway's shared rate buckets, so
 * every instance counts the same. If those can't be reached, it refuses:
 * enumerating listed companies is never worth an outage's leniency.
 */

/** One request every two seconds per address, after a burst of ten. */
export const DISCOVERY_PER_CLIENT = { emissionMs: 2_000, toleranceMs: 18_000 } as const;
/** Twenty a second across every address, after a burst of a hundred. */
export const DISCOVERY_OVERALL = { emissionMs: 50, toleranceMs: 4_950 } as const;

/**
 * Which step is asking. Each has its own buckets, per address and overall, at
 * the same rates: searching for companies can't use up the allowance that
 * starts sign-ins, so a flood of lookups never stops customers who have
 * already found their company from signing in (and the reverse).
 */
export type DiscoveryStep = "discover" | "start";

/** `discover` keeps the keys it had before `start` got its own. */
const KEY_PREFIX: Readonly<Record<DiscoveryStep, string>> = {
  discover: "customer-discovery",
  start: "customer-sign-in-start",
};

export type DiscoveryAdmission =
  { readonly allowed: true } | { readonly allowed: false; readonly retryAfterSeconds: number };

function clientKey(headers: Headers, step: DiscoveryStep): string {
  const digest = createHash("sha256")
    .update(`hypequery:customer-discovery:v1\0${clientAddress(headers)}`)
    .digest("hex")
    .slice(0, 32);
  return `${KEY_PREFIX[step]}:client:${digest}`;
}

export async function admitDiscoveryRequest(
  headers: Headers,
  dependencies: {
    readonly store?: GatewayLimiterStore;
    readonly now?: () => Date;
    /** Whose buckets to count against; company discovery unless said. */
    readonly step?: DiscoveryStep;
  } = {},
): Promise<DiscoveryAdmission> {
  const store =
    dependencies.store ?? (await import("@/lib/limits/limiter-store")).postgresGatewayLimiterStore;
  const now = dependencies.now?.() ?? new Date();
  const step = dependencies.step ?? "discover";
  try {
    for (const [key, rate] of [
      [clientKey(headers, step), DISCOVERY_PER_CLIENT],
      [`${KEY_PREFIX[step]}:all`, DISCOVERY_OVERALL],
    ] as const) {
      const admitted = await store.consumeRate({ key, ...rate, now });
      if (!admitted.allowed) {
        return {
          allowed: false,
          retryAfterSeconds: Math.max(1, Math.ceil(admitted.retryAfterMs / 1_000)),
        };
      }
    }
    return { allowed: true };
  } catch {
    return { allowed: false, retryAfterSeconds: 5 };
  }
}
