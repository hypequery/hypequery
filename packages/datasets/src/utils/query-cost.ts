import type { StatementStatistics } from '../query-builder-protocol.js';
import type { MetricResultMeta, QueryCost, QueryCostSetting } from '../types.js';

/** Hands out one statistics callback per statement a query runs. */
export interface StatementCostCollector {
  statement(): (statistics: StatementStatistics) => void;
}

interface CostedResult {
  meta?: MetricResultMeta;
}

function sumOf(
  reported: readonly StatementStatistics[],
  statements: number,
  counter: 'readRows' | 'readBytes' | 'elapsedMs',
): number | undefined {
  // A partial sum would read as a cheap query, so report all of it or none.
  if (statements === 0 || reported.length !== statements) return undefined;
  let total = 0;
  for (const statistics of reported) {
    const value = statistics[counter];
    if (value === undefined) return undefined;
    total += value;
  }
  return total;
}

/**
 * Measures one dataset call. `measure` wraps the function that runs the query,
 * inside the result cache; `attach` adds the call's cost to what the cache
 * returned, so a stored entry never carries the cost of the query that filled it.
 */
export class QueryCostTracker {
  private own: QueryCost | undefined;

  constructor(
    private readonly identity: Pick<QueryCost, 'dataset' | 'tenant'>,
    private readonly report: ((cost: QueryCost) => void) | undefined,
  ) {}

  static for(
    setting: QueryCostSetting | undefined,
    identity: { dataset: string; tenant: string | undefined },
  ): QueryCostTracker | undefined {
    if (!setting) return undefined;
    const { dataset, tenant } = identity;
    return new QueryCostTracker(
      tenant === undefined ? { dataset } : { dataset, tenant },
      typeof setting === 'function' ? setting : undefined,
    );
  }

  async measure<T>(run: (costs: StatementCostCollector) => Promise<T>): Promise<T> {
    const reported: StatementStatistics[] = [];
    let statements = 0;
    const result = await run({
      statement: () => {
        statements += 1;
        return statistics => { reported.push(statistics); };
      },
    });
    const readRows = sumOf(reported, statements, 'readRows');
    const readBytes = sumOf(reported, statements, 'readBytes');
    const elapsedMs = sumOf(reported, statements, 'elapsedMs');
    const queryIds = reported.flatMap(statistics => statistics.queryId ?? []);
    this.own = {
      ...this.identity,
      cached: false,
      statements,
      ...(readRows === undefined ? {} : { readRows }),
      ...(readBytes === undefined ? {} : { readBytes }),
      ...(elapsedMs === undefined ? {} : { elapsedMs }),
      ...(queryIds.length === 0 ? {} : { queryIds }),
    };
    this.notify(this.own);
    return result;
  }

  async attach<T extends CostedResult>(pending: Promise<T>): Promise<T> {
    const result = await pending;
    // A stale hit also starts a refresh, whose cost is reported on its own.
    let cost = result.meta?.cache?.hit ? undefined : this.own;
    if (!cost) {
      cost = { ...this.identity, cached: true };
      this.notify(cost);
    }
    return { ...result, meta: { ...result.meta, cost } };
  }

  private notify(cost: QueryCost): void {
    try {
      this.report?.({ ...cost });
    } catch (error) {
      console.error('[hypequery/datasets] queryCost callback failed', error);
    }
  }
}
