import type { StatementOptions, StatementStatistics } from '../query-builder-protocol.js';
import type { MetricResultMeta, QueryCost, QueryCostSetting } from '../types.js';

/** Hands out the callbacks for each statement a query runs. */
export interface StatementCostCollector {
  statement(): Required<Pick<StatementOptions, 'onStatistics' | 'onCached'>>;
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
    let started = 0;
    let cached = 0;
    let running = true;
    const statement: StatementCostCollector['statement'] = () => {
      started += 1;
      let ownRows = true;
      return {
        onStatistics: statistics => {
          // The builder's cache answered this call, or the call has ended: a query nobody waits for.
          if (!running || !ownRows) this.notify(this.costOf([statistics], 1));
          else reported.push(statistics);
        },
        onCached: () => {
          ownRows = false;
          cached += 1;
        },
      };
    };
    let result: T;
    try {
      result = await run({ statement });
    } finally {
      running = false;
    }
    if (started > 0 && cached === started) return result;
    this.own = this.costOf(reported, started - cached);
    this.notify(this.own);
    return result;
  }

  private costOf(reported: readonly StatementStatistics[], statements: number): QueryCost {
    const readRows = sumOf(reported, statements, 'readRows');
    const readBytes = sumOf(reported, statements, 'readBytes');
    const elapsedMs = sumOf(reported, statements, 'elapsedMs');
    const queryIds = reported.flatMap(statistics => statistics.queryId ?? []);
    return {
      ...this.identity,
      cached: false,
      // A `backend` runs its own statements and doesn't count them.
      ...(statements === 0 ? {} : { statements }),
      ...(readRows === undefined ? {} : { readRows }),
      ...(readBytes === undefined ? {} : { readBytes }),
      ...(elapsedMs === undefined ? {} : { elapsedMs }),
      ...(queryIds.length === 0 ? {} : { queryIds }),
    };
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
    const log = (error: unknown) => console.error('[hypequery/datasets] queryCost callback failed', error);
    try {
      // The callback may be async; its rejection must not reach the process either.
      Promise.resolve(this.report?.({ ...cost })).catch(log);
    } catch (error) {
      log(error);
    }
  }
}
