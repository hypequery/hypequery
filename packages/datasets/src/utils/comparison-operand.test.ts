import { describe, expect, it } from 'vitest';
import { comparisonOperand } from './comparison-operand.js';

describe('comparisonOperand', () => {
  it.each([
    'amount', 'shop.orders.amount', '"shop"."orders"."amount"', '`order`.id', 'upper(region_code)', '(a OR b)',
    "if(a = 1 OR b = 2, 'x', concat(')', c))", 'quantile(0.5)(x)', 'tags[1]',
  ])('leaves %s as it is', sql => expect(comparisonOperand(sql)).toBe(sql));

  it.each([
    'a = 1 OR b = 2', '(a) OR (b)', "'a' OR 'b'", '"a" OR "b"', '`a`OR`b`', 'f(a)OR(b)', 'a + b', 'a::text', 'NOT(a)', '(a)OR b', 'NOT a', 'a IS NULL',
  ])('groups %s', sql => expect(comparisonOperand(sql)).toBe(`(${sql})`));
});
