import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import {
  ACCESS_PROFILE_QUERY,
  checkQueryBounds,
  parseAccessProfile,
  unboundedChecksReason,
} from "./access-profile";
import type { ClickHouseTarget } from "./connection-input";
import type { DiscoveredSchema } from "./introspection";
import { ClickHouseConnectionError, type ClickHouseQuery } from "./clickhouse-query";
import { checkMemoryBytes } from "./check-memory";
import {
  CHECK_BLOCK_ROWS,
  MeasureCheck,
  MeasureCheckCoverage,
  MEASURE_CHECK_LIMITS,
  measureCheckFingerprint,
  UnboundedProfileError,
  VerificationQuery,
} from "./measure-check-types";
import {
  exceptionCodeOf,
  isLimitError,
  TOO_MANY_ROWS,
  unreachableError,
} from "./measure-check-compare";
import { planMeasureChecks, type Job } from "./measure-check-plan";
import { readCheckResult } from "./measure-check-results";
import { sampleTenants, type TenantScope } from "./measure-check-tenants";
import { countedRows } from "./measure-check-sql";
export * from "./measure-check-types";
export { measureRowsFrom } from "./measure-check-sql";

/** All applicable cells are present, including skipped unsupported/capped checks. Full scans or throw; never partial LIMIT totals. */
export async function runMeasureChecks(
  schema: DiscoveredSchema,
  contract: ProtocolDeploymentContractAnyVersion,
  query: VerificationQuery,
  now = () => Date.now(),
): Promise<MeasureCheck[]> {
  const fingerprint = measureCheckFingerprint(contract, schema);
  const started = now();
  let queries = 0;
  const counted: VerificationQuery = (sql) => {
    queries++;
    return query(sql);
  };
  const tenants = await sampleTenants(schema, contract.datasets, counted);
  const jobs = planMeasureChecks(schema, contract, fingerprint, tenants);
  // One query per runnable check on top of the tenant lookups already made.
  const queryCap = Math.min(
    MEASURE_CHECK_LIMITS.maxQueries,
    Math.max(
      MEASURE_CHECK_LIMITS.queries,
      queries + jobs.filter((job) => job.sql && !job.unsupported).length,
    ),
  );

  // A check that reads too many rows for one measure reads the same rows for the next one on that
  // table (or join), so it isn't run again: the budget goes to checks that can finish. A join (J1)
  // or tenant-coverage (S1) check is dominated by the join or the whole-table read, not the
  // measure, so its memory and time caps hold for every measure on the shape too. A
  // re-check on the rows one measure counts reads its own rows: its shape names the measure.
  const tooLarge = new Map<string, number | undefined>();
  const shapeOf = (job: Job, own?: string) =>
    `${job.result.dataset}\n${job.result.check}\n${job.result.relationship ?? ""}${own ? `\n${own}` : ""}`;
  const out = (budget: number) =>
    queries >= budget || now() - started >= MEASURE_CHECK_LIMITS.deadlineMs;

  async function runJob(job: Job, budget: number, own?: string): Promise<MeasureCheck> {
    const skip = (reason: string, coverage?: MeasureCheckCoverage): MeasureCheck => ({
      ...job.result,
      outcome: "skipped",
      reason,
      ...(coverage ? { coverage } : {}),
      proof: null,
    });
    if (!job.sql || job.unsupported)
      return skip(
        job.unsupported ?? "Unsupported check.",
        job.noVerifier ? "no-verifier" : undefined,
      );
    if (out(budget)) return skip("Verification budget exhausted; this cell is unverified.");
    const shape = shapeOf(job, own);
    if (tooLarge.has(shape)) return skip(tooLargeReason(tooLarge.get(shape)), "too-large");
    queries++;
    const sql = job.sql;
    let body: string;
    try {
      body = await query(sql);
    } catch (error) {
      if (error instanceof UnboundedProfileError) return skip(error.message, "profile");
      if (isLimitError(error)) {
        // The row cap holds for every measure on the shape; time and memory do on joins and
        // tenant coverage, but depend on the measure's own aggregate elsewhere.
        const code = exceptionCodeOf(error);
        if (code === TOO_MANY_ROWS || job.result.check === "J1" || job.result.check === "S1")
          tooLarge.set(shape, code);
        return skip(tooLargeReason(code), "too-large");
      }
      return skip(queryFailure(error));
    }
    try {
      const lines = body.trim().split("\n");
      if (lines.length !== 1) throw new Error("Expected one complete aggregate result.");
      const row = JSON.parse(lines[0]!) as Record<string, unknown>;
      return readCheckResult(job, row, { sql, result: row, at: new Date(now()).toISOString() });
    } catch {
      return skip(UNREADABLE);
    }
  }

  const checks: MeasureCheck[] = new Array(jobs.length);
  await pool(jobs.length, async (index) => {
    checks[index] = await runJob(jobs[index]!, queryCap);
  });

  // The sample is a tenant's first rows in sort order, which may hold none of the rows a
  // measure counts (`nps_group = 'promoter'`). Such a measure is checked again on the rows it
  // counts, in a tenant that has them, within what is left of the run's budget.
  const empty = [
    ...new Set(
      checks.flatMap((check, index) =>
        NO_VALUES.test(check.reason ?? "") && jobs[index]!.sql
          ? [`${check.dataset}\n${check.measure}`]
          : [],
      ),
    ),
  ];
  const recheckCap = Math.min(MEASURE_CHECK_LIMITS.maxQueries, queryCap + empty.length * 6);
  for (const key of empty) {
    if (out(recheckCap)) break;
    const [datasetName, measureName] = key.split("\n") as [string, string];
    const dataset = contract.datasets.find((item) => item.name === datasetName);
    const measure = dataset?.measures.find((item) => item.name === measureName);
    if (!dataset || !measure || "kind" in measure) continue;
    let where: string;
    try {
      where = countedRows(dataset, measure);
    } catch {
      continue;
    }
    const scoped = tenants.has(dataset.name)
      ? await sampleTenants(schema, [dataset], counted, new Map([[dataset.name, where]]))
      : new Map<string, TenantScope>();
    const only = {
      ...contract,
      datasets: contract.datasets.map((item) =>
        item.name === dataset.name ? { ...item, measures: [measure] } : { ...item, measures: [] },
      ),
    } as ProtocolDeploymentContractAnyVersion;
    const again = planMeasureChecks(schema, only, fingerprint, new Map([...tenants, ...scoped]), {
      counted: true,
    });
    const indices = checks.flatMap((check, index) =>
      check.dataset === datasetName &&
      check.measure === measureName &&
      NO_VALUES.test(check.reason ?? "")
        ? [index]
        : [],
    );
    await pool(indices.length, async (at) => {
      const index = indices[at]!;
      const cell = again.find(
        (job) =>
          job.result.check === checks[index]!.check &&
          (job.result.relationship ?? "") === (checks[index]!.relationship ?? ""),
      );
      if (cell?.sql) checks[index] = await runJob(cell, recheckCap, measureName);
    });
  }
  return checks;
}

const NO_VALUES = /nothing to cross-check/;

/** Runs `count` tasks, `MEASURE_CHECK_LIMITS.concurrency` at a time. */
async function pool(count: number, task: (index: number) => Promise<void>) {
  let next = 0;
  await Promise.all(
    Array.from({ length: MEASURE_CHECK_LIMITS.concurrency }, async () => {
      while (next < count) await task(next++);
    }),
  );
}

const NO_CLAIM = "No verification claim was made.";
const UNREADABLE = `The check returned a result hypequery couldn't read as one number. ${NO_CLAIM}`;

/**
 * Which cap a check hit, by ClickHouse's exception code (the app's own time
 * budget has none). Every cap leaves the measure confirmable.
 */
function tooLargeReason(code: number | undefined) {
  const { rows, bytes, queryTimeoutSeconds } = MEASURE_CHECK_LIMITS;
  const mib = (value: number) => `${value / 1024 ** 2} MiB`;
  const cap =
    code === 158 || code === 307
      ? `it would read more than the ${rows.toLocaleString("en-US")} rows (${mib(bytes)}) a check may read`
      : code === 241
        ? "the table or query exceeds the memory limit for onboarding checks"
        : code === 191
          ? "it collects more distinct keys than a check may hold"
          : code === 396
            ? "its result is larger than a check may return"
            : `it runs longer than the ${queryTimeoutSeconds} seconds a check may take`;
  return `Too large to check: ${cap}. Confirm the measure if you have checked this number another way.`;
}

/** A check query that failed for a reason other than a cap; ClickHouse's message is never kept. */
function queryFailure(error: unknown) {
  // A dropped connection says nothing about the query; it only needs a retry.
  if (unreachableError(error))
    return `ClickHouse could not be reached during this check. ${NO_CLAIM}`;
  const code = exceptionCodeOf(error);
  return error instanceof ClickHouseConnectionError && code !== undefined
    ? `ClickHouse rejected the check query (error ${code}). ${NO_CLAIM}`
    : `The check could not run. ${NO_CLAIM}`;
}

/** Real ClickHouse transport with physical read/join/group caps and throw-on-overflow. */
export async function verifyMeasures<C extends ClickHouseTarget>(
  creds: C,
  queryClickHouse: ClickHouseQuery<C>,
  schema: DiscoveredSchema,
  contract: ProtocolDeploymentContractAnyVersion,
) {
  const deadlineMs = Date.now() + MEASURE_CHECK_LIMITS.deadlineMs;
  let settings: Record<string, string | number> | undefined;
  /** `readonly = 1` refuses per-query settings, so its own profile must bound the queries. */
  let profileBounded = false;
  let unbounded: string | undefined;
  try {
    const profile = parseAccessProfile(
      await queryClickHouse(creds, ACCESS_PROFILE_QUERY, {
        maxBytes: MEASURE_CHECK_LIMITS.resultBytes,
        timeoutMs: MEASURE_CHECK_LIMITS.timeoutMs,
        deadlineMs,
      }),
    );
    if (!profile) throw new Error("Unreadable profile.");
    if (profile.readonly === 1) {
      // The app's own API queries run under this profile; verification may too, if it is bounded.
      if (checkQueryBounds(profile, creds).kind === "unbounded")
        unbounded = unboundedChecksReason(creds, { confirm: true });
      else profileBounded = true;
      throw new Error("Profile-bounded.");
    }
    settings = {
      optimize_move_to_prewhere: 0,
      optimize_move_to_prewhere_if_final: 0,
      do_not_merge_across_partitions_select_final: 0,
      readonly: 2,
      cancel_http_readonly_queries_on_client_close: 1,
      max_execution_time: MEASURE_CHECK_LIMITS.queryTimeoutSeconds,
      timeout_overflow_mode: "throw",
      max_threads: 2,
      max_block_size: CHECK_BLOCK_ROWS,
      max_rows_to_read: MEASURE_CHECK_LIMITS.rows,
      max_bytes_to_read: MEASURE_CHECK_LIMITS.bytes,
      read_overflow_mode: "throw",
      max_rows_to_group_by: MEASURE_CHECK_LIMITS.rows,
      group_by_overflow_mode: "throw",
      max_rows_in_join: MEASURE_CHECK_LIMITS.rows,
      max_bytes_in_join: MEASURE_CHECK_LIMITS.bytes,
      join_overflow_mode: "throw",
      max_result_rows: 1,
      max_result_bytes: MEASURE_CHECK_LIMITS.resultBytes,
      result_overflow_mode: "throw",
      output_format_json_quote_64bit_integers: 1,
    };
  } catch {
    /* An unavailable or immutable profile yields explicit skipped cells. */
  }
  return runMeasureChecks(schema, contract, async (sql) => {
    if (unbounded) throw new UnboundedProfileError(unbounded);
    if (!settings && !profileBounded) throw new Error("Bounded verification unavailable.");
    return queryClickHouse(creds, sql, {
      // Memory is per query: a FINAL read gets more (check-memory.ts).
      ...(settings ? { settings: { ...settings, max_memory_usage: checkMemoryBytes(sql) } } : {}),
      maxBytes: MEASURE_CHECK_LIMITS.resultBytes,
      timeoutMs: MEASURE_CHECK_LIMITS.timeoutMs,
      deadlineMs,
    });
  });
}

/**
 * Reasons a stored result came from a run that didn't finish its work, not from the data, so
 * the check runs again. ("Query refused" is how older runs stored any failed query; "of
 * memory a check may use" is a run under the fixed 128 MiB cap, before FINAL reads got more.)
 */
const TRANSIENT =
  /budget exhausted|could not be reached|rejected the check query|couldn't read as one number|could not run|Query refused|No tenant could be picked|of memory a check may use/;

/**
 * Stored measure checks that still stand for this exact model and schema, or
 * null when they must run again: none stored, any from another fingerprint, or
 * any that only stopped because the run ran short (budget, connection, refusal).
 * Accepting measures or saving what was just checked then reuses them instead
 * of querying ClickHouse again.
 */
export function reusableMeasureChecks(
  stored: readonly MeasureCheck[] | undefined,
  contract: ProtocolDeploymentContractAnyVersion,
  schema: DiscoveredSchema,
): readonly MeasureCheck[] | null {
  if (!stored?.length) return null;
  const fingerprint = measureCheckFingerprint(contract, schema);
  if (stored.some((check) => check.fingerprint !== fingerprint)) return null;
  if (stored.some((check) => TRANSIENT.test(check.reason ?? ""))) return null;
  return stored;
}
