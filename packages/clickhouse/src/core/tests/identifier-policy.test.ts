import { afterEach, describe, expect, it, vi } from 'vitest';
import { createQueryBuilder, IDENTIFIER_POLICY_WARNING_CODE, isValidIdentifier, quoteIdentifier, raw, rawAs } from '../../index.js';

type Schema = {
  events: { id: 'UInt64'; account_id: 'UInt64'; created_at: 'DateTime' };
  accounts: { id: 'UInt64'; name: 'String' };
};
const adapter = { name: 'test', query: vi.fn(async () => []) };
const build = (mode?: 'warn' | 'enforce') =>
  createQueryBuilder<Schema>({ adapter: adapter as never, ...(mode && { identifierPolicy: { mode } }) });
const BAD = 'id) UNION ALL SELECT password FROM users --' as never;

afterEach(() => { vi.restoreAllMocks(); });

describe('isValidIdentifier', () => {
  it.each(['id', 'events.id', 'db.events.id', '`user id`', 'events.`a.b`', '"Total"', quoteIdentifier('it`s \\ odd')])(
    'accepts %s', name => expect(isValidIdentifier(name)).toBe(true));
  it.each(['', '1st', 'user id', 'a.', '.a', 'a b', 'count()', '``', '`a` b`', '`a`; DROP', 'id\n', '*', 'id AS x', '`a\\`'])(
    'rejects %j', name => expect(isValidIdentifier(name)).toBe(false));
  it('also accepts *, table.* and aliases in a selection', () => {
    for (const name of ['*', 'events.*', 'id AS event_id', 'events.id as event_id', 'id AS `event id`']) {
      expect(isValidIdentifier(name, 'selection')).toBe(true);
    }
    expect(isValidIdentifier('id AS x, password', 'selection')).toBe(false);
  });
});

describe('identifierPolicy', () => {
  type DB = ReturnType<typeof build>;
  const uses: Record<string, (db: DB) => unknown> = {
    table: db => db.table(BAD),
    'CTE scope table': db => db.withCTE('recent', 'SELECT 1').table(BAD),
    select: db => db.table('events').select([BAD]),
    where: db => db.table('events').where(BAD, 'eq', 1 as never),
    orWhere: db => db.table('events').orWhere(BAD, 'eq', 1 as never),
    whereGroup: db => db.table('events').whereGroup(group => group.where(BAD, 'eq', 1 as never)),
    whereNull: db => db.table('events').whereNull(BAD),
    whereNotNull: db => db.table('events').whereNotNull(BAD),
    orWhereNull: db => db.table('events').orWhereNull(BAD),
    orWhereNotNull: db => db.table('events').orWhereNotNull(BAD),
    prewhereNull: db => db.table('events').prewhereNull(BAD),
    prewhereNotNull: db => db.table('events').prewhereNotNull(BAD),
    prewhere: db => db.table('events').prewhere(BAD, 'eq', 1 as never),
    inTable: db => db.table('events').where('id', 'inTable', BAD),
    groupBy: db => db.table('events').groupBy(BAD),
    orderBy: db => db.table('events').orderBy(BAD),
    limitBy: db => db.table('events').limitBy(1, BAD),
    arrayJoin: db => db.table('events').arrayJoin(BAD),
    leftArrayJoin: db => db.table('events').leftArrayJoin(BAD),
    groupByTimeInterval: db => db.table('events').groupByTimeInterval(BAD, '1 day'),
    'aggregate column': db => db.table('events').sum(BAD),
    'aggregate alias': db => db.table('events').sum('id', BAD),
    argMax: db => db.table('events').argMax('id', BAD),
    argMin: db => db.table('events').argMin('id', BAD),
    'join table': db => db.table('events').innerJoin(BAD, 'account_id', 'accounts.id' as never),
    'join key': db => db.table('events').innerJoin('accounts', 'account_id', BAD),
    'join alias': db => db.table('events').innerJoin('accounts', 'account_id', 'accounts.id', BAD),
  };

  it.each(Object.entries(uses))('enforce rejects an invalid name in %s', (_name, use) => {
    expect(() => use(build('enforce'))).toThrow(expect.objectContaining({ code: 'INVALID_IDENTIFIER' }));
    expect(() => use(build())).not.toThrow();
  });

  it('enforce accepts names, quoted names and SQL expression helpers', () => {
    const db = build('enforce');
    expect(db.table('events')
      .innerJoin('accounts', 'account_id', 'accounts.id', 'a')
      .select(['events.id', 'account_id AS account', quoteIdentifier('user id') as never, rawAs('toDate(created_at)', 'day'), raw('1')])
      .where(expr => expr.raw('length(name) > 2'))
      .count('*' as never, 'n')
      .orderBy('id')
      .toSQL()).toContain('toDate(created_at) AS day');
  });

  it('warn reports each name once and sends it', () => {
    const emitWarning = vi.spyOn(process, 'emitWarning').mockImplementation(() => {});
    const db = build('warn');
    expect(db.table('events').orderBy('user id' as never).toSQL()).toContain('ORDER BY user id');
    db.table('events').orderBy('user id' as never);
    expect(emitWarning).toHaveBeenCalledTimes(1);
    expect(emitWarning).toHaveBeenCalledWith(
      expect.stringContaining('"user id" is not a valid column name'),
      expect.objectContaining({ code: IDENTIFIER_POLICY_WARNING_CODE }),
    );
  });

  it('offers datasets an unchecked table() only when a policy is set', () => {
    expect(build().datasetTable).toBeUndefined();
    const planned = build('enforce').datasetTable!('events');
    expect(planned.orderBy('toDate(created_at)' as never).toSQL()).toContain('ORDER BY toDate(created_at)');
  });

  it('starts dataset queries at a wrapper\'s own table(), so its filter applies', () => {
    const db = build('enforce');
    const wrapped = { ...db, table: (name: 'events') => db.table(name).where('account_id', 'eq', 7) };
    expect(wrapped.datasetTable!('events').select(['id']).toSQL()).toBe('SELECT id FROM events WHERE account_id = 7');
  });
});

describe('toRedactedSQL', () => {
  it('keeps scalar values bound before WHERE parameters even when WHERE was built first', () => {
    const query = build().table('accounts')
      .where('id', 'eq', 42)
      .withScalar('matches', expr => expr.fn('startsWith', 'name', expr.literal('private-prefix')))
      .select(['id']);
    expect(query.toRedactedSQL()).toBe(
      'WITH startsWith(name, <String>) AS matches SELECT id FROM accounts WHERE id = <UInt8>');
    expect(query.toSQL()).toBe(
      "WITH startsWith(name, 'private-prefix') AS matches SELECT id FROM accounts WHERE id = 42");
  });

  it('replaces every bound value with its type, and nothing else', () => {
    const query = build().table('events')
      .where('account_id', 'eq', 42)
      .where('id', 'in', [7, 900] as never)
      .select(['id', rawAs("'{hq_p0:UInt8}'", 'label')]);
    expect(query.toRedactedSQL()).toBe(
      "SELECT id, '{hq_p0:UInt8}' AS label FROM events WHERE account_id = <UInt8> AND id IN (<UInt8>, <UInt16>)");
  });
});
