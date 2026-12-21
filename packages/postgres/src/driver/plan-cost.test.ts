import { describe, expect, it } from 'vitest';
import { assertPlanCost, totalCost } from './plan-cost.js';

const explainRows = (cost: unknown) => [{ 'QUERY PLAN': [{ Plan: { 'Node Type': 'Seq Scan', 'Total Cost': cost } }] }];

describe('plan cost ceiling', () => {
  it('reads the root plan cost from parsed or text EXPLAIN JSON', () => {
    expect(totalCost(explainRows(12.5))).toBe(12.5);
    expect(totalCost([{ 'QUERY PLAN': JSON.stringify(explainRows(3)[0]!['QUERY PLAN']) }])).toBe(3);
    expect(totalCost([])).toBeUndefined();
  });

  it('refuses a plan above the ceiling and runs EXPLAIN with the bound values', async () => {
    const calls: { text: string; values?: unknown[] }[] = [];
    const client = {
      query: async (config: { text: string; values?: unknown[] }) => { calls.push(config); return { rows: explainRows(5000) }; },
      release: () => {},
    };
    await expect(assertPlanCost(client as never, 'SELECT * FROM t WHERE a = $1', [1], 100)).rejects.toThrow(/estimated cost \(5000\) exceeds the ceiling of 100/);
    await expect(assertPlanCost(client as never, 'SELECT 1', [], 10_000)).resolves.toBeUndefined();
    expect(calls[0]).toMatchObject({ text: 'EXPLAIN (FORMAT JSON) SELECT * FROM t WHERE a = $1', values: [1] });
  });
});
