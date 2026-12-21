import type { PgClientLike } from './pg-driver.js';

/**
 * Refuse *sql* before it runs when the planner estimates it above *maxCost*.
 * `EXPLAIN` (never `ANALYZE`) only plans, with the same bound values, inside
 * the query's own transaction. Costs are the planner's arbitrary units
 * (`seq_page_cost` = 1); calibrate the ceiling with `EXPLAIN` on real queries.
 */
export async function assertPlanCost(
  client: PgClientLike,
  sql: string,
  parameters: readonly unknown[],
  maxCost: number,
): Promise<void> {
  const { rows } = await client.query({
    text: `EXPLAIN (FORMAT JSON) ${sql}`,
    values: [...parameters],
    queryMode: 'extended',
  });
  const cost = totalCost(rows);
  if (cost !== undefined && cost > maxCost) {
    throw new Error(
      `The query's estimated cost (${Math.round(cost)}) exceeds the ceiling of ${maxCost}. `
      + 'Narrow its time range or filters, or add an index on what it filters by.',
    );
  }
}

/** The root plan's `Total Cost` from `EXPLAIN (FORMAT JSON)` rows. */
export function totalCost(rows: readonly unknown[]): number | undefined {
  const first = rows[0] as Record<string, unknown> | undefined;
  const raw = first?.['QUERY PLAN'];
  const document: unknown = typeof raw === 'string' ? JSON.parse(raw) : raw;
  const plan = Array.isArray(document) ? (document[0] as { Plan?: { 'Total Cost'?: unknown } } | undefined)?.Plan : undefined;
  const cost = plan?.['Total Cost'];
  return typeof cost === 'number' && Number.isFinite(cost) ? cost : undefined;
}
