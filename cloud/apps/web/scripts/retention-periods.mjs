/**
 * How long an organisation's request logs, chats and audit log are kept: the
 * default each instance starts with, and what an organisation may set instead
 * (`organization_retention`, Settings › Data retention). The clean-up scripts,
 * the app's queries and the settings form all read these. No imports: the
 * browser may read it.
 */
export const RETENTION_PERIODS = Object.freeze({
  /** `gateway_request_log` and `assistant_request_log`, from when the request started. */
  requestLogs: Object.freeze({
    column: "request_log_days",
    defaultDays: 7,
    minDays: 1,
    maxDays: 365,
  }),
  /** The app's assistant chats and embedded chats, from when each was last used. */
  chats: Object.freeze({ column: "chat_days", defaultDays: 90, minDays: 1, maxDays: 730 }),
  /** `audit_event`. The floor keeps a quarter's record of who shortened what. */
  auditLog: Object.freeze({
    column: "audit_log_days",
    defaultDays: 400,
    minDays: 90,
    maxDays: 3_650,
  }),
});

/**
 * The days in force, as SQL, from `organization_retention` joined as
 * `retention` (a LEFT JOIN: most organisations have no row). No row, no value
 * or one outside the range is the default, so a setting that can't be read
 * never deletes sooner than the default would.
 */
export function retentionDaysSql(period, alias = "retention") {
  const { column, defaultDays, minDays, maxDays } = period;
  return `CASE WHEN ${alias}.${column} BETWEEN ${minDays} AND ${maxDays} THEN ${alias}.${column} ELSE ${defaultDays} END`;
}

/** The time before which rows are past the period, as SQL. Whole 24-hour days, whatever the time zone. */
export function retentionCutoffSql(period, now = "$1") {
  return `(${now}::timestamptz - make_interval(hours => 24 * (${retentionDaysSql(period)})))`;
}
