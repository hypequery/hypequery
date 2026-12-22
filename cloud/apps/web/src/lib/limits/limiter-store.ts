import { sql } from "drizzle-orm";

import { db } from "@/db";

/**
 * The shared state behind the gateway limiter.
 *
 * Every operation is a single SQL statement, because the production driver
 * (Neon over HTTP) has no interactive transactions. Each one is still atomic
 * across gateway instances: `INSERT ... ON CONFLICT DO UPDATE ... WHERE`
 * locks the row and evaluates its condition against the latest committed
 * version, so two instances can never both take the last unit of capacity.
 */
export interface GatewayLimiterStore {
  /**
   * Admits one request against a sustained-rate-with-burst bucket (the generic
   * cell rate algorithm). Returns the milliseconds to wait when refused.
   */
  consumeRate(input: {
    readonly key: string;
    readonly emissionMs: number;
    readonly toleranceMs: number;
    readonly now: Date;
  }): Promise<
    { readonly allowed: true } | { readonly allowed: false; readonly retryAfterMs: number }
  >;
  /** Gives back one admission, when a later bucket refused the same request. */
  refundRate(input: { readonly key: string; readonly emissionMs: number }): Promise<void>;
  /** Takes one of `max` concurrent leases on `key`, or refuses. */
  acquireLease(input: {
    readonly key: string;
    readonly lease: string;
    readonly max: number;
    readonly now: Date;
  }): Promise<boolean>;
  releaseLease(input: { readonly key: string; readonly lease: string }): Promise<void>;
  /**
   * Counts one admission against `key`'s quota for one UTC day (`YYYY-MM-DD`),
   * or refuses once `limit` have been admitted that day.
   */
  consumeQuota(input: {
    readonly key: string;
    readonly day: string;
    readonly limit: number;
  }): Promise<boolean>;
  /** Gives back one admission, when another bucket refused the same request. */
  refundQuota(input: { readonly key: string; readonly day: string }): Promise<void>;
  /**
   * Drops rate rows idle long enough to be indistinguishable from absent ones,
   * and quota rows for days that have ended.
   */
  sweep(now: Date): Promise<void>;
}

function milliseconds(value: number) {
  return sql`(${value}::double precision * interval '1 millisecond')`;
}

const postgresStore: GatewayLimiterStore = {
  async consumeRate({ key, emissionMs, toleranceMs, now }) {
    const at = now.toISOString();
    const admitted = await db.execute(sql`
      INSERT INTO gateway_rate_bucket (key, tat)
      VALUES (${key}, ${at}::timestamptz + ${milliseconds(emissionMs)})
      ON CONFLICT (key) DO UPDATE
        SET tat = greatest(gateway_rate_bucket.tat, ${at}::timestamptz) + ${milliseconds(emissionMs)}
        WHERE greatest(gateway_rate_bucket.tat, ${at}::timestamptz) - ${at}::timestamptz
          <= ${milliseconds(toleranceMs)}
      RETURNING key
    `);
    if (admitted.rows.length > 0) return { allowed: true as const };

    const current = await db.execute(sql`
      SELECT extract(epoch FROM (greatest(tat, ${at}::timestamptz) - ${at}::timestamptz)) * 1000 AS ahead_ms
      FROM gateway_rate_bucket WHERE key = ${key}
    `);
    const aheadMs = Number((current.rows[0] as { ahead_ms?: unknown } | undefined)?.ahead_ms ?? 0);
    return { allowed: false as const, retryAfterMs: Math.max(1, aheadMs - toleranceMs) };
  },

  async refundRate({ key, emissionMs }) {
    await db.execute(sql`
      UPDATE gateway_rate_bucket SET tat = tat - ${milliseconds(emissionMs)} WHERE key = ${key}
    `);
  },

  async acquireLease({ key, lease, max, now }) {
    const nowMs = now.getTime();
    const live = sql`ARRAY(
      SELECT held FROM unnest(gateway_concurrency.leases) AS held
      WHERE split_part(held, '@', 2)::bigint > ${nowMs}
    )`;
    const acquired = await db.execute(sql`
      INSERT INTO gateway_concurrency (key, leases)
      VALUES (${key}, ARRAY[${lease}]::text[])
      ON CONFLICT (key) DO UPDATE
        SET leases = ${live} || ${lease}::text
        WHERE cardinality(${live}) < ${max}
      RETURNING key
    `);
    return acquired.rows.length > 0;
  },

  async releaseLease({ key, lease }) {
    await db.execute(sql`
      UPDATE gateway_concurrency SET leases = array_remove(leases, ${lease}::text) WHERE key = ${key}
    `);
  },

  async consumeQuota({ key, day, limit }) {
    const admitted = await db.execute(sql`
      INSERT INTO gateway_daily_quota (key, day, count)
      SELECT ${key}, ${day}::date, 1 WHERE ${limit} >= 1
      ON CONFLICT (key, day) DO UPDATE
        SET count = gateway_daily_quota.count + 1
        WHERE gateway_daily_quota.count < ${limit}
      RETURNING key
    `);
    return admitted.rows.length > 0;
  },

  async refundQuota({ key, day }) {
    await db.execute(sql`
      UPDATE gateway_daily_quota SET count = count - 1
      WHERE key = ${key} AND day = ${day}::date AND count > 0
    `);
  },

  async sweep(now) {
    await db.execute(sql`
      DELETE FROM gateway_rate_bucket WHERE tat < ${now.toISOString()}::timestamptz - interval '1 hour'
    `);
    // Yesterday is kept, so a request admitted just before midnight can still be refunded.
    await db.execute(sql`
      DELETE FROM gateway_daily_quota
      WHERE day < (${now.toISOString()}::timestamptz AT TIME ZONE 'UTC')::date - 1
    `);
  },
};

export const postgresGatewayLimiterStore: GatewayLimiterStore = Object.freeze(postgresStore);
