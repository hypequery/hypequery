import { describe, expect, it } from 'vitest';
import { isReservedSqlWord } from './sql-reserved-words.js';

describe('isReservedSqlWord', () => {
  it('flags words Postgres refuses as a bare alias, in any case', () => {
    for (const word of ['order', 'user', 'group', 'left', 'Order', 'TABLE']) expect(isReservedSqlWord(word)).toBe(true);
  });

  it('accepts ordinary and camelCase names', () => {
    for (const word of ['customer', 'orderRef', 'orders', 'currentUser', 'status']) expect(isReservedSqlWord(word)).toBe(false);
  });
});
