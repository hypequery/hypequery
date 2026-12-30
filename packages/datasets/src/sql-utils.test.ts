import { describe, expect, it } from 'vitest';

import {
  escapeRegExp,
  isSafeSQLIdentifier,
  quoteSQLIdentifier,
  stripSqlLiterals,
  validateSQLIdentifier,
} from './sql-utils.js';

describe('sql-utils', () => {
  it('accepts safe SQL identifiers', () => {
    expect(isSafeSQLIdentifier('orders')).toBe(true);
    expect(isSafeSQLIdentifier('_tenant_1')).toBe(true);
    expect(isSafeSQLIdentifier('a1_b2')).toBe(true);
  });

  it('rejects unsafe SQL identifiers', () => {
    expect(isSafeSQLIdentifier('1orders')).toBe(false);
    expect(isSafeSQLIdentifier('order-id')).toBe(false);
    expect(isSafeSQLIdentifier('orders.total')).toBe(false);
    expect(isSafeSQLIdentifier('orders total')).toBe(false);
    expect(isSafeSQLIdentifier('')).toBe(false);
  });

  it('throws with context when validating unsafe identifiers', () => {
    expect(() => validateSQLIdentifier('order-id', 'dimension name')).toThrow(
      'Invalid dimension name: "order-id". Must contain only letters, numbers, and underscores, and start with a letter or underscore.',
    );
    expect(() => validateSQLIdentifier('order_id', 'dimension name')).not.toThrow();
  });

  it('quotes identifiers with backticks and escapes embedded backticks', () => {
    expect(quoteSQLIdentifier('orders')).toBe('`orders`');
    expect(quoteSQLIdentifier('bad`name')).toBe('`bad``name`');
  });
});

describe('stripSqlLiterals', () => {
  it('blanks a single-quoted literal but keeps surrounding code', () => {
    // The 4-character literal `'; '` becomes 4 spaces; everything else survives.
    expect(stripSqlLiterals("concat(name, '; ')")).toBe('concat(name,     )');
  });

  it('preserves length so offsets survive', () => {
    const sql = "replaceAll(note, '--', '')";
    expect(stripSqlLiterals(sql)).toHaveLength(sql.length);
  });

  it('treats a doubled quote as an escape, not a close', () => {
    expect(stripSqlLiterals("a || 'it''s' || b")).toBe('a ||         || b');
  });

  it('treats a backslash as escaping the next character', () => {
    expect(stripSqlLiterals("'it\\'s'")).toBe('       ');
  });

  it('blanks double-quoted and backtick-quoted identifiers', () => {
    expect(stripSqlLiterals('"col" + `other`')).toBe('      +        ');
  });

  it('leaves an expression with no literals untouched', () => {
    expect(stripSqlLiterals('amount - discount')).toBe('amount - discount');
  });

  it('keeps quoted-identifier text when asked, blanking only the delimiters', () => {
    expect(stripSqlLiterals('`amount` - discount', { keepQuotedIdentifiers: true })).toBe(
      ' amount  - discount',
    );
  });

  it('still blanks string literals when keeping quoted identifiers', () => {
    // `'a;b'` is 5 characters, so 5 spaces; `` `col` `` keeps its text as ` col `.
    expect(stripSqlLiterals("concat('a;b', `col`)", { keepQuotedIdentifiers: true })).toBe(
      'concat(     ,  col )',
    );
  });

  it('preserves length in both modes', () => {
    const sql = '`amount` - "other"';
    expect(stripSqlLiterals(sql, { keepQuotedIdentifiers: true })).toHaveLength(sql.length);
    expect(stripSqlLiterals(sql)).toHaveLength(sql.length);
  });

  it('throws on an unterminated literal', () => {
    expect(() => stripSqlLiterals("name' ; DROP")).toThrow(/Unterminated ' literal/);
  });
});

describe('escapeRegExp', () => {
  it('escapes regex metacharacters', () => {
    expect(new RegExp(escapeRegExp('amount(')).test('amount(')).toBe(true);
  });

  it('stops a metacharacter from matching something else', () => {
    expect(new RegExp(`^${escapeRegExp('a+')}$`).test('aaa')).toBe(false);
  });
});
