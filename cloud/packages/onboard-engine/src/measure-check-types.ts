import { withEndpointPaths } from "./endpoint-paths";
import { createHash } from "node:crypto";
import { lowestVersionShape } from "./contract-versions";
import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import { type DiscoveredSchema } from "./introspection";

export type Dataset = ProtocolDeploymentContractAnyVersion["datasets"][number];

export type MeasureCheck = {
  /**
   * M1 raw vs current rows, M2 an independent second route, J1 join fan-out,
   * S1 every counted row belongs to a tenant (tenant-scoped datasets only).
   */
  readonly check: "M1" | "M2" | "J1" | "S1";
  readonly dataset: string;
  readonly measure: string;
  readonly relationship?: string;
  readonly applicable: boolean;
  readonly outcome: "passed" | "failed" | "skipped";
  readonly reason: string;
  /**
   * `no-verifier`: the app cannot check this cell for this kind of measure or data, so a
   * member may confirm it explicitly. Absent on skipped cells that may pass on a rerun.
   */
  readonly coverage?: MeasureCheckCoverage;
  /** Set when the table is larger than the sample and both routes read the same sampled rows. */
  readonly scope?: { readonly kind: "sample"; readonly rows: number };
  /**
   * Tenant-scoped datasets: M1, M2 and J1 ran inside one sampled tenant with the
   * executor's tenant filter, so they are per-tenant evidence, never a global total.
   */
  readonly withinTenant?: true;
  readonly fingerprint: string;
  readonly difference?: string;
  readonly rowDifference?: string;
  readonly rowImpactPercent?: number | null;
  readonly impactPercent?: number | null;
  /** Customer-only: never include these in assistant context or logs. */
  readonly proof: {
    readonly sql: string;
    readonly result: Record<string, unknown>;
    readonly at: string;
  } | null;
};

/**
 * Why a skipped cell may be confirmed by a member instead of rerun:
 * `no-verifier` — no check exists for this measure or data shape;
 * `too-large` — the check exceeds the read caps (no sort key to sample by, or a huge join);
 * `profile` — the connection's settings profile cannot bound verification queries.
 */
export type MeasureCheckCoverage = "no-verifier" | "too-large" | "profile";

/**
 * Rows per read block in the app's checks. Reading in sort order opens every
 * part at once, each with a block buffer; at ClickHouse's default (65,536
 * rows) a table with dozens of unmerged parts overruns the checks' memory cap
 * before reading anything useful (re-test 2026-10-28: `events`, 49 parts).
 */
export const CHECK_BLOCK_ROWS = 8192;

export const MEASURE_CHECK_LIMITS = {
  // The 20 s deadline and per-query caps bound the cost. A run may make one query per planned
  // check (and its tenant lookups), at least `queries` and at most `maxQueries`: the cap only
  // stops a runaway plan, it never cuts a plan of ordinary size short.
  queries: 100,
  maxQueries: 400,
  concurrency: 2,
  deadlineMs: 20_000,
  timeoutMs: 2_500,
  /** Rows both routes read: the first rows in sort-key order, ties included. */
  sampleRows: 10_000,
  /** Physical read caps; time, threads and memory are what protect the cluster. */
  rows: 2_000_000,
  bytes: 256 * 1024 ** 2,
  /** Per check query: ClickHouse's max_execution_time. Memory is per query (check-memory.ts). */
  queryTimeoutSeconds: 2,
  resultBytes: 8192,
} as const;

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, item]) => [key, canonical(item)]),
    );
  return value;
}

export function measureCheckFingerprint(
  contract: ProtocolDeploymentContractAnyVersion,
  schema: DiscoveredSchema,
) {
  return createHash("sha256")
    .update(
      // Version-neutral, so a draft upgraded to the contract 3 shape keeps its checks.
      JSON.stringify(
        canonical([
          lowestVersionShape(withEndpointPaths(contract)),
          schema.database,
          schema.tables,
        ]),
      ),
    )
    .digest("hex");
}

/** No check exists for this measure shape; distinct from a check that could not finish. */
export class NoVerifierError extends Error {}

/** Raised by the transport when the connection cannot bound verification at all. */
export class UnboundedProfileError extends Error {}

export type VerificationQuery = (sql: string) => Promise<string>;
