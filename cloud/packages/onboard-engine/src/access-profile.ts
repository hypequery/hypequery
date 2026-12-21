import type { ConnectionCapability } from "./connection-capabilities";
import { DEFAULT_QUERY_LIMITS, MIN_RESULT_ROWS_LIMIT } from "./query-limits";

/**
 * What a ClickHouse user's profile enforces, read by the connection test.
 *
 * A `readonly = 1` user rejects any per-query setting that differs from its
 * profile, so for such a user the executor sends none and the profile is all
 * the protection there is. `readonly = 0` and `readonly = 2` users accept the
 * executor's settings, so their profile values don't matter here.
 */
export type ClickHouseAccessProfile = {
  readonly readonly: 0 | 1 | 2;
  readonly cancelOnClientClose: boolean;
  readonly quote64BitIntegers: boolean;
  readonly maxExecutionTime: number;
  readonly timeoutOverflowMode: string;
  readonly maxThreads: number;
  readonly maxMemoryUsage: number;
  readonly maxResultRows: number;
  readonly maxResultBytes: number;
  readonly resultOverflowMode: string;
};

const PROFILE_SETTINGS = [
  "readonly",
  "cancel_http_readonly_queries_on_client_close",
  "output_format_json_quote_64bit_integers",
  "max_execution_time",
  "timeout_overflow_mode",
  "max_threads",
  "max_memory_usage",
  "max_result_rows",
  "max_result_bytes",
  "result_overflow_mode",
] as const;

/**
 * One round trip that proves the credentials work and reads the settings the
 * user's profile enforces. `getSetting` changes nothing, so it is allowed at
 * every `readonly` level.
 */
export const ACCESS_PROFILE_QUERY = `SELECT ${PROFILE_SETTINGS.map(
  (name) => `toString(getSetting('${name}'))`,
).join(", ")} FORMAT TabSeparated`;

function flag(value: string) {
  if (value === "1" || value === "true") return true;
  if (value === "0" || value === "false") return false;
  return undefined;
}

function count(value: string) {
  return /^\d+$/.test(value) ? Number(value) : undefined;
}

/** Parses the probe's single TSV row, or returns null for anything unexpected. */
export function parseAccessProfile(body: string): ClickHouseAccessProfile | null {
  const fields = body.replace(/\n$/, "").split("\t");
  if (fields.length !== PROFILE_SETTINGS.length) return null;
  const [
    readonly,
    cancelOnClientClose,
    quote64BitIntegers,
    maxExecutionTime,
    timeoutOverflowMode,
    maxThreads,
    maxMemoryUsage,
    maxResultRows,
    maxResultBytes,
    resultOverflowMode,
  ] = fields as [string, string, string, string, string, string, string, string, string, string];

  const level = count(readonly);
  const parsed = {
    cancelOnClientClose: flag(cancelOnClientClose),
    quote64BitIntegers: flag(quote64BitIntegers),
    maxExecutionTime: count(maxExecutionTime),
    maxThreads: count(maxThreads),
    maxMemoryUsage: count(maxMemoryUsage),
    maxResultRows: count(maxResultRows),
    maxResultBytes: count(maxResultBytes),
  };
  if (level !== 0 && level !== 1 && level !== 2) return null;
  if (Object.values(parsed).some((value) => value === undefined)) return null;

  return {
    readonly: level,
    ...(parsed as { [K in keyof typeof parsed]: NonNullable<(typeof parsed)[K]> }),
    timeoutOverflowMode,
    resultOverflowMode,
  };
}

export type ReadonlyRiskId =
  | "cancellation"
  | "precision"
  | "time-limit"
  | "memory-limit"
  | "thread-limit"
  | "result-limit"
  | "page-size";

export type ReadonlyRisk = {
  readonly id: ReadonlyRiskId;
  readonly title: string;
  readonly detail: string;
  /** Profile settings that remove this risk, as `name = value`. */
  readonly fix: readonly string[];
};

const limits = DEFAULT_QUERY_LIMITS;
const GiB = 1024 ** 3;
const MiB = 1024 ** 2;

/** 0 means "no limit" in ClickHouse; anything above `max` is looser than the app's. */
function unbounded(value: number, max: number) {
  return value === 0 || value > max;
}

/**
 * What a `readonly = 1` user loses, given its profile. Empty for other levels:
 * the executor sets these itself for `readonly = 0` and `readonly = 2` users.
 */
export function readonlyRisks(profile: ClickHouseAccessProfile): ReadonlyRisk[] {
  if (profile.readonly !== 1) return [];
  const risks: ReadonlyRisk[] = [];

  if (!profile.cancelOnClientClose) {
    risks.push({
      id: "cancellation",
      title: "Cancelled queries keep running",
      detail:
        "When a caller disconnects or a request times out, ClickHouse keeps running the query on your cluster until it finishes.",
      fix: ["cancel_http_readonly_queries_on_client_close = 1"],
    });
  }
  if (!profile.quote64BitIntegers) {
    risks.push({
      id: "precision",
      title: "Large integers can be rounded",
      detail:
        "Int64 and UInt64 values above 2^53, such as IDs and large counts, are returned as JSON numbers and can silently lose precision.",
      fix: ["output_format_json_quote_64bit_integers = 1"],
    });
  }
  if (
    unbounded(profile.maxExecutionTime, limits.maxExecutionSeconds) ||
    profile.timeoutOverflowMode !== "throw"
  ) {
    risks.push({
      id: "time-limit",
      title: "No per-query time limit",
      detail: `A slow query can run past hypequery's ${limits.maxExecutionSeconds}-second budget and keep your cluster busy after hypequery has given up on it.`,
      fix: [
        `max_execution_time = ${limits.maxExecutionSeconds}`,
        "timeout_overflow_mode = 'throw'",
      ],
    });
  }
  if (unbounded(profile.maxMemoryUsage, limits.maxMemoryBytes)) {
    risks.push({
      id: "memory-limit",
      title: "No per-query memory limit",
      detail: `One expensive query can use more than ${limits.maxMemoryBytes / GiB} GiB of memory on your cluster.`,
      fix: [`max_memory_usage = ${limits.maxMemoryBytes}`],
    });
  }
  if (unbounded(profile.maxThreads, limits.maxThreads)) {
    risks.push({
      id: "thread-limit",
      title: "No per-query thread limit",
      detail: `One query can use ${profile.maxThreads === 0 ? "every" : profile.maxThreads} CPU thread${profile.maxThreads === 1 ? "" : "s"} on your cluster rather than ${limits.maxThreads}.`,
      fix: [`max_threads = ${limits.maxThreads}`],
    });
  }
  if (
    unbounded(profile.maxResultRows, limits.maxResultRows) ||
    unbounded(profile.maxResultBytes, limits.maxResultBytes) ||
    profile.resultOverflowMode !== "throw"
  ) {
    risks.push({
      id: "result-limit",
      title: "No result size limit",
      detail: `A query can build a result far larger than hypequery returns (${limits.maxResultRows.toLocaleString("en-US")} rows, ${limits.maxResultBytes / MiB} MiB) before it is refused.`,
      fix: [
        `max_result_rows = ${limits.maxResultRows}`,
        `max_result_bytes = ${limits.maxResultBytes}`,
        "result_overflow_mode = 'throw'",
      ],
    });
  } else if (profile.maxResultRows < MIN_RESULT_ROWS_LIMIT) {
    risks.push({
      id: "page-size",
      title: "Large pages will fail",
      detail: `Your profile allows ${profile.maxResultRows.toLocaleString("en-US")} result rows, fewer than a full page of ${(MIN_RESULT_ROWS_LIMIT - 1).toLocaleString("en-US")} plus the next-page check, so large pages will be refused.`,
      fix: [`max_result_rows = ${limits.maxResultRows}`],
    });
  }
  return risks;
}

/** What the connection test reports to the browser: no raw settings, only the verdict. */
export type ReadonlyAccessReport = {
  readonly readonly: 0 | 1 | 2;
  readonly risks: readonly ReadonlyRisk[];
  readonly capabilities?: readonly ConnectionCapability[];
  /** SQL for a profile that removes every risk, or null when there are none. */
  readonly profileFix: string | null;
};

export function readonlyAccessReport(
  profile: ClickHouseAccessProfile,
  username: string,
): ReadonlyAccessReport {
  const risks = readonlyRisks(profile);
  return { readonly: profile.readonly, risks, profileFix: readonlyProfileFix(risks, username) };
}

/**
 * The profile the app recommends, in ClickHouse SQL, or null when there are no
 * risks. `readonly = 2` still blocks writes but lets the app send its own small
 * limits per query; each limit is also a `MAX` constraint, so no query can
 * loosen it. Values are the app's default query limits, so the two agree.
 */
export function readonlyProfileFix(risks: readonly ReadonlyRisk[], username: string) {
  if (risks.length === 0) return null;
  const quoted = /^[A-Za-z_][A-Za-z0-9_]*$/.test(username)
    ? username
    : `\`${username.replace(/\\/g, "\\\\").replace(/`/g, "``")}\``;
  const capped = (name: string, value: number) => `${name} = ${value} MAX ${value}`;
  return [
    "CREATE SETTINGS PROFILE hypequery_cloud SETTINGS",
    [
      "readonly = 2",
      capped("max_execution_time", limits.maxExecutionSeconds),
      "timeout_overflow_mode = 'throw'",
      capped("max_memory_usage", limits.maxMemoryBytes),
      capped("max_threads", limits.maxThreads),
      capped("max_result_rows", limits.maxResultRows),
      capped("max_result_bytes", limits.maxResultBytes),
      "result_overflow_mode = 'throw'",
      "cancel_http_readonly_queries_on_client_close = 1",
      "output_format_json_quote_64bit_integers = 1",
    ]
      .map((line) => `    ${line}`)
      .join(",\n"),
    `TO ${quoted};`,
  ].join("\n");
}

/** One line on what the user's readonly level means for the app. */
export function readonlyLevelSummary(level: 0 | 1 | 2) {
  return level === 2
    ? "readonly = 2: writes are blocked and hypequery sets its own limits on every query. Recommended."
    : level === 1
      ? "readonly = 1: writes are blocked, but ClickHouse refuses hypequery's per-query limits, so queries and checks run within this user's profile limits."
      : "readonly = 0: this user can write. hypequery only reads and sets its own limits, but a read-only user (readonly = 2) is safer.";
}

/**
 * How the app's checks may bound their queries on this profile. `own`: send our
 * own small limits per query (readonly 0 or 2). `profile`: readonly 1 refuses
 * per-query settings, so send none and rely on the profile's limits, which it
 * has. Otherwise a reason the checks can't run bounded, to show once.
 */
export type CheckQueryBounds =
  | { readonly kind: "own" }
  | { readonly kind: "profile" }
  | { readonly kind: "unbounded"; readonly reason: string };

/** The parts of a target that say whether it is a hosted upload reader. */
type UploadReaderTarget = { database?: string; username?: string; hostedUpload?: boolean };

/**
 * A project's reader on hypequery's hosted upload store (decision 0023): a
 * connection the app saved with origin `upload`, whose user and database are
 * both `up_<32 hex>`. A customer's own connection named that way is not one.
 * hypequery provisions its profile, so a missing limit is hypequery's to fix,
 * never the member's.
 */
export function isHostedUploadReader(target: UploadReaderTarget | undefined) {
  return (
    target !== undefined &&
    target.hostedUpload === true &&
    /^up_[0-9a-f]{32}$/.test(target.database ?? "") &&
    target.username === target.database
  );
}

/** Why checks don't run on an unbounded `readonly = 1` profile, and who can fix it. */
export function unboundedChecksReason(
  target: UploadReaderTarget | undefined,
  { confirm = false }: { confirm?: boolean } = {},
) {
  if (isHostedUploadReader(target))
    return `hypequery's hosted store isn't limiting this project's queries yet, so checks don't run on it. That's on hypequery's side, not your data${confirm ? "; confirm this measure if it looks right" : ""}.`;
  return `This connection's settings profile sets no time, memory or thread limits and refuses hypequery's, so hypequery doesn't run data checks on it. Apply the recommended profile in Settings → Connection${confirm ? ", or confirm this measure" : ""}.`;
}

export function checkQueryBounds(
  profile: ClickHouseAccessProfile,
  target?: UploadReaderTarget & { unboundedChecksConsent?: boolean },
): CheckQueryBounds {
  if (profile.readonly !== 1) return { kind: "own" };
  const missing = readonlyRisks(profile).filter((risk) =>
    ["cancellation", "time-limit", "memory-limit", "thread-limit"].includes(risk.id),
  );
  if (!missing.length) return { kind: "profile" };
  // The member agreed to run checks without limits (item 22): the same narrow
  // check queries run, under the user's own profile.
  if (target?.unboundedChecksConsent === true) return { kind: "profile" };
  // hypequery provisions and limits the hosted store's readers (decision 0023), so
  // checks run on them regardless: a missing limit is ours to fix, not a reason to
  // hold the member's measures. Reported once per probe so it reaches our logs.
  if (isHostedUploadReader(target)) {
    console.warn(
      `[upload-store] reader ${target!.username} lacks query limits (${missing.map((risk) => risk.id).join(", ")}); checks run anyway.`,
    );
    return { kind: "profile" };
  }
  return { kind: "unbounded", reason: unboundedChecksReason(target) };
}
