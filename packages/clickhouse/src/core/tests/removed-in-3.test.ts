import { describe, expect, it } from 'vitest';
import * as entry from '../../index.js';

const db = () => entry.createQueryBuilder<{ events: { id: 'UInt32' } }>({
  adapter: { name: 'test', query: async <T>() => [] as T[] },
});

describe('APIs removed in 3.0', () => {
  it.each([
    'ClickHouseConnection', 'logger', 'generateTypes', 'sql', 'dimension', 'metric', 'validateDatasets', 'getDatasetSchema',
  ])('does not export %s', name => {
    expect(entry).not.toHaveProperty(name);
  });

  it.each(['rawQuery', 'rawStream', 'rawArrowStream'])('has no db.%s()', name => {
    expect(db()).not.toHaveProperty(name);
  });

  it.each(['raw', 'getConfig', 'toSQLWithParams'])('has no .%s() on a query', name => {
    expect(name in db().table('events')).toBe(false);
  });

  // Published adapters written for 2.x (chDB's among them) import these to
  // implement the positional adapter contract, which 3.0 still accepts.
  it('keeps what positional adapters import', () => {
    expect(entry.substituteParameters('SELECT ?', ["it's"])).toBe("SELECT 'it''s'");
    expect(entry.escapeValue(1)).toBe('1');
  });
});
