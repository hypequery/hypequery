import { describe, expect, it } from 'vitest';
import { hiddenColumnName } from './hidden-column.js';

describe('hiddenColumnName', () => {
  it('keeps the base name when no output uses it', () => {
    expect(hiddenColumnName('_hq_period_order', ['period', 'revenue'])).toBe('_hq_period_order');
  });

  it('appends underscores until the name is free', () => {
    expect(hiddenColumnName('_hq_period_order', ['_hq_period_order', '_hq_period_order_'])).toBe('_hq_period_order__');
  });
});
