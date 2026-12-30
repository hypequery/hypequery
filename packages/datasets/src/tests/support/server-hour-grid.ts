import type { createQueryBuilder } from '../../../../clickhouse/src/index.js';

type QueryBuilder = ReturnType<typeof createQueryBuilder>;

/**
 * ClickHouse 26.12 (ClickHouse#131620) starts hours on the wall clock after a
 * fractional UTC offset change; earlier servers keep a `:30` grid for the rest
 * of that local day. Hourly results across such a change depend on the grid.
 */
export async function hasWallClockHourGrid(db: QueryBuilder): Promise<boolean> {
  const [row] = await db.datasetStatements.query("SELECT toString(toStartOfHour(toDateTime('2026-10-04 03:45:00', 'Australia/Lord_Howe'))) AS hour", []) as { hour: string }[];
  return row!.hour === '2026-10-04 03:00:00';
}

/** Periods the server itself would group a row into with `toStartOfHour`. */
export async function offServerHourGrid(db: QueryBuilder, periods: readonly unknown[], timezone: string): Promise<string[]> {
  const rows = await db.datasetStatements.query(
    `SELECT p FROM (SELECT arrayJoin(${`[${periods.map(() => '?').join(', ')}]`}) AS p) WHERE toStartOfHour(parseDateTime64BestEffort(p, 9, '${timezone}')) != parseDateTime64BestEffort(p, 9, '${timezone}')`,
    periods.map(String),
  ) as { p: string }[];
  return rows.map(row => row.p);
}
