import type { QueryCost } from '@hypequery/datasets';

/** A symbol, so neither a context factory nor a caller's input can set it. */
const QUERY_COST_REPORTER = Symbol('hypequery.queryCostReporter');

type Reporter = (cost: QueryCost) => void;

/** Gives the request's handler a way to report costs to the API's `onQueryCost` hook. */
export function attachQueryCostReporter(context: object, reporter: Reporter): void {
  (context as Record<symbol, unknown>)[QUERY_COST_REPORTER] = reporter;
}

export function queryCostReporter(context: object): Reporter | undefined {
  return (context as Record<symbol, Reporter | undefined>)[QUERY_COST_REPORTER];
}
