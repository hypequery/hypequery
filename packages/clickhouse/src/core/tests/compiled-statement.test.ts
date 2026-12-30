import { describe, it, expect, vi } from 'vitest';
import { Readable } from 'stream';
import { ClickHouseAdapter } from '../adapters/clickhouse-adapter.js';
import type { DatabaseAdapter } from '../adapters/database-adapter.js';
import { createQueryBuilder } from '../query-builder.js';
import { compiled, param } from '../compiled/template.js';
import { toCompiledStatement } from '../compiled/from-positional.js';
import { toPositionalStatement } from '../compiled/to-positional.js';
import { isCompiledStatement } from '../compiled/compiled-statement.js';
import { inferParameter } from '../utils/parameter-inference.js';
import { HypequeryError, toHypequeryError } from '../errors/hypequery-error.js';
import { raw } from '../utils/sql-expressions.js';
import { escapeValue, substituteParameters } from '../utils.js';

type Schema = {
  events: {
    id: 'UInt64';
    account_id: 'UInt64';
    status: 'String';
    created_at: 'DateTime';
    amount: 'Float64';
  };
};

function positionalAdapter(rows: unknown[] = []) {
  const query = vi.fn().mockResolvedValue(rows);
  const adapter: DatabaseAdapter = { name: 'positional', query };
  return { adapter, query };
}

function mockClient(rows: unknown[] = []) {
  const json = vi.fn().mockResolvedValue(rows);
  return {
    query: vi.fn().mockResolvedValue({ json, stream: () => Readable.from([]) }),
    exec: vi.fn(),
    command: vi.fn().mockResolvedValue({ query_id: 'cmd-1' }),
    insert: vi.fn(),
    close: vi.fn(),
  };
}

describe('inferParameter', () => {
  it('gives integers the type ClickHouse gives the same literal', () => {
    expect(inferParameter(0)).toEqual({ type: 'UInt8', value: 0 });
    expect(inferParameter(255)).toEqual({ type: 'UInt8', value: 255 });
    expect(inferParameter(256)).toEqual({ type: 'UInt16', value: 256 });
    expect(inferParameter(70000)).toEqual({ type: 'UInt32', value: 70000 });
    expect(inferParameter(5_000_000_000)).toEqual({ type: 'UInt64', value: 5_000_000_000 });
    expect(inferParameter(-1)).toEqual({ type: 'Int8', value: -1 });
    expect(inferParameter(-129)).toEqual({ type: 'Int16', value: -129 });
    expect(inferParameter(-40000)).toEqual({ type: 'Int32', value: -40000 });
    expect(inferParameter(18446744073709551615n)).toEqual({ type: 'UInt64', value: '18446744073709551615' });
    expect(inferParameter(-9223372036854775808n)).toEqual({ type: 'Int64', value: '-9223372036854775808' });
    expect(inferParameter(18446744073709551616n)).toEqual({ type: 'UInt128', value: '18446744073709551616' });
  });

  it('binds unsafe integral numbers as the digits the rendered literal sends', () => {
    expect(inferParameter(2 ** 60)).toEqual({ type: 'UInt64', value: String(2 ** 60) });
    expect(inferParameter(2 ** 60)).toEqual({ type: 'UInt64', value: escapeValue(2 ** 60) });
    expect(inferParameter(-(2 ** 60))).toEqual({ type: 'Int64', value: '-1152921504606847000' });
  });

  it('types floats, booleans, strings, dates and compound values', () => {
    expect(inferParameter(1.5)).toEqual({ type: 'Float64', value: 1.5 });
    expect(inferParameter(true)).toEqual({ type: 'Bool', value: true });
    expect(inferParameter("it's")).toEqual({ type: 'String', value: "it's" });
    expect(inferParameter(new Date('2026-03-01T00:00:00Z'))).toEqual({
      type: "DateTime('UTC')",
      value: '2026-03-01 00:00:00',
    });
    expect(inferParameter(new Date('2026-03-01T00:00:00.123Z'))).toEqual({
      type: "DateTime64(3, 'UTC')",
      value: '2026-03-01 00:00:00.123',
    });
    expect(inferParameter({ a: [1, 'x'] })).toEqual({ type: 'String', value: '{"a":[1,"x"]}' });
    expect(inferParameter(null)).toBeNull();
  });

  it('rejects values that cannot be bound', () => {
    expect(() => inferParameter(Number.NaN)).toThrow(/non-finite/);
    expect(() => inferParameter(Infinity)).toThrow(/non-finite/);
    expect(() => inferParameter(undefined)).toThrow(/Cannot bind undefined/);
    expect(() => inferParameter(new Date('nope'))).toThrow(/invalid Date/);
  });
});

describe('toCompiledStatement', () => {
  it('replaces positional placeholders with typed named ones', () => {
    const statement = toCompiledStatement('SELECT * FROM t WHERE a = ? AND b IN (?, ?) AND c = ?', [42, 'x', 'y', null]);
    expect(statement).toEqual({
      version: 1,
      operation: 'query',
      sql: 'SELECT * FROM t WHERE a = {hq_p0:UInt8} AND b IN ({hq_p1:String}, {hq_p2:String}) AND c = NULL',
      parameters: [
        { name: 'hq_p0', type: 'UInt8', value: 42 },
        { name: 'hq_p1', type: 'String', value: 'x' },
        { name: 'hq_p2', type: 'String', value: 'y' },
      ],
    });
    expect(isCompiledStatement(statement)).toBe(true);
  });

  it('never puts a value into the SQL text', () => {
    const hostile = "x' OR 1=1 --";
    const statement = toCompiledStatement('SELECT ? AS v', [hostile]);
    expect(statement.sql).toBe('SELECT {hq_p0:String} AS v');
    expect(statement.sql).not.toContain('OR 1=1');
  });

  it('leaves question marks in literals, identifiers and comments alone', () => {
    const statement = toCompiledStatement("SELECT '?', `a?` /* ? */ FROM t WHERE x = ?", [1]);
    expect(statement.sql).toBe("SELECT '?', `a?` /* ? */ FROM t WHERE x = {hq_p0:UInt8}");
  });

  it('rejects a placeholder count mismatch', () => {
    expect(() => toCompiledStatement('SELECT ?', [])).toThrow(/Mismatch/);
  });

  it('carries operation and non-empty settings', () => {
    expect(toCompiledStatement('SELECT 1', [], { operation: 'command', settings: {} })).toEqual({
      version: 1, operation: 'command', sql: 'SELECT 1', parameters: [],
    });
    expect(toCompiledStatement('SELECT 1', [], { settings: { final: 1 } }).settings).toEqual({ final: 1 });
  });

  it('round-trips to the same rendered SQL through the positional fallback', () => {
    const sql = 'SELECT * FROM t WHERE a = ? AND s = ? AND d >= ?';
    const params = [7, "o'brien", new Date('2026-01-02T03:04:05Z')];
    const positional = toPositionalStatement(toCompiledStatement(sql, params));
    expect(substituteParameters(positional.sql, positional.parameters)).toBe(
      "SELECT * FROM t WHERE a = CAST(7, 'UInt8') AND s = CAST('o''brien', 'String') AND d >= CAST('2026-01-02 03:04:05', 'DateTime(''UTC'')')",
    );
  });
});

describe('compiled template', () => {
  it('binds plain values with inferred types and param() with explicit ones', () => {
    const ids = [1, 2];
    const statement = compiled`SELECT * FROM events WHERE account_id = ${param('UInt64', 42)} AND status = ${'active'} AND id IN ${param('Array(UInt64)', ids)}`;
    expect(statement.sql).toBe(
      'SELECT * FROM events WHERE account_id = {hq_p0:UInt64} AND status = {hq_p1:String} AND id IN {hq_p2:Array(UInt64)}',
    );
    expect(statement.parameters).toEqual([
      { name: 'hq_p0', type: 'UInt64', value: 42 },
      { name: 'hq_p1', type: 'String', value: 'active' },
      { name: 'hq_p2', type: 'Array(UInt64)', value: [1, 2] },
    ]);
  });

  it('inlines trusted expressions and writes null as NULL', () => {
    const statement = compiled`SELECT ${raw('count()')} FROM events WHERE deleted_at IS ${null}`;
    expect(statement).toEqual({
      version: 1,
      operation: 'query',
      sql: 'SELECT count() FROM events WHERE deleted_at IS NULL',
      parameters: [],
    });
  });

  it('rejects undefined values and malformed types', () => {
    expect(() => compiled`SELECT ${undefined}`).toThrow(/undefined/);
    expect(() => param('String}', 'x')).toThrow(/Invalid ClickHouse parameter type/);
    expect(() => param('  ', 'x')).toThrow(/Invalid ClickHouse parameter type/);
  });
});

describe('QueryBuilder.compile', () => {
  it('compiles builder filters, IN lists and settings to a compiled statement', () => {
    const { adapter } = positionalAdapter();
    const db = createQueryBuilder<Schema>({ adapter });
    const statement = db
      .table('events')
      .select(['id'])
      .where('account_id', 'eq', 42)
      .where('status', 'in', ['active', 'paused'])
      .settings({ max_execution_time: 5 })
      .compile();

    expect(statement.sql).toBe(
      'SELECT id FROM events WHERE account_id = {hq_p0:UInt8} AND status IN ({hq_p1:String}, {hq_p2:String})',
    );
    expect(statement.parameters.map(p => p.value)).toEqual([42, 'active', 'paused']);
    expect(statement.settings).toEqual({ max_execution_time: 5 });
  });

  it('havingRaw appends to HAVING, and raw() still does the same', () => {
    const { adapter } = positionalAdapter();
    const db = createQueryBuilder<Schema>({ adapter });
    const base = db.table('events').select(['account_id']).sum('amount', 'total').groupBy('account_id');
    expect(base.havingRaw('total > 10').toSQL()).toContain('HAVING total > 10');
    expect(base.raw('total > 10').toSQL()).toBe(base.havingRaw('total > 10').toSQL());
  });
});

describe('db.query / stream / command', () => {
  it('falls back to the positional contract for adapters without compiled support', async () => {
    const { adapter, query } = positionalAdapter([{ n: 1 }]);
    const db = createQueryBuilder<Schema>({ adapter });

    const rows = await db.query(compiled`SELECT count() AS n FROM events WHERE id = ${7}`, { queryId: 'q1' });

    expect(rows).toEqual([{ n: 1 }]);
    expect(query).toHaveBeenCalledWith(
      "SELECT count() AS n FROM events WHERE id = CAST(?, 'UInt8')",
      [7],
      { queryId: 'q1' },
    );
  });

  it('prefers queryCompiled and merges statement settings under per-call settings', async () => {
    const queryCompiled = vi.fn().mockResolvedValue([]);
    const adapter: DatabaseAdapter = { name: 'compiled', query: vi.fn(), queryCompiled };
    const db = createQueryBuilder<Schema>({ adapter });
    const statement = db.table('events').select(['id']).settings({ final: 1, max_threads: 2 }).compile();

    await db.query(statement, { clickhouseSettings: { max_threads: 4 } });

    expect(adapter.query).not.toHaveBeenCalled();
    expect(queryCompiled).toHaveBeenCalledWith(statement, { clickhouseSettings: { final: 1, max_threads: 4 } });
  });

  it('wraps failures in HypequeryError with a stable code and the driver error as cause', async () => {
    const driverError = Object.assign(new Error('Timeout exceeded'), { code: '159', type: 'TIMEOUT_EXCEEDED' });
    const adapter: DatabaseAdapter = { name: 'failing', query: vi.fn().mockRejectedValue(driverError) };
    const db = createQueryBuilder<Schema>({ adapter });

    const error = await db.query(compiled`SELECT 1`).catch(e => e);

    expect(error).toBeInstanceOf(HypequeryError);
    expect(error.code).toBe('QUERY_TIMEOUT');
    expect(error.clickhouseCode).toBe(159);
    expect(error.cause).toBe(driverError);
  });

  it('rejects SQL strings with a pointer to the compiled API', async () => {
    const { adapter } = positionalAdapter();
    const db = createQueryBuilder<Schema>({ adapter });
    await expect(db.query('SELECT 1' as any)).rejects.toMatchObject({ code: 'UNSUPPORTED' });
  });

  it('runs commands through command(), or through query() as a fallback', async () => {
    const command = vi.fn().mockResolvedValue({ queryId: 'c1' });
    const withCommand: DatabaseAdapter = { name: 'cmd', query: vi.fn(), command };
    await expect(createQueryBuilder<Schema>({ adapter: withCommand }).command(compiled`OPTIMIZE TABLE events FINAL`))
      .resolves.toEqual({ queryId: 'c1' });
    expect(command.mock.calls[0]![0].operation).toBe('command');

    const { adapter, query } = positionalAdapter();
    await createQueryBuilder<Schema>({ adapter }).command(compiled`TRUNCATE TABLE events`, { queryId: 'x' });
    expect(query).toHaveBeenCalledWith('TRUNCATE TABLE events', [], { queryId: 'x' });
  });

  it('reports streaming as unsupported on adapters without streams', async () => {
    const { adapter } = positionalAdapter();
    const db = createQueryBuilder<Schema>({ adapter });
    await expect(db.stream(compiled`SELECT 1`)).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    await expect(db.streamArrow(compiled`SELECT 1`)).rejects.toMatchObject({ code: 'UNSUPPORTED' });
  });

  it('reports a custom abort reason as ABORTED before dispatch and during a read', async () => {
    const reason = new Error('cancelled');
    const client = mockClient();
    const db = createQueryBuilder<Schema>({ adapter: new ClickHouseAdapter({ client: client as any }) });
    const beforeDispatch = await db.query(compiled`SELECT 1`, { abortSignal: AbortSignal.abort(reason) })
      .catch((e: unknown) => e);
    expect(beforeDispatch).toBeInstanceOf(HypequeryError);
    expect(beforeDispatch).toMatchObject({ code: 'ABORTED', cause: reason });
    expect(client.query).not.toHaveBeenCalled();

    const controller = new AbortController();
    const adapter = {
      name: 'streams',
      query: vi.fn(),
      stream: vi.fn(async () => new ReadableStream<unknown[]>({
        pull(c) {
          controller.abort(reason);
          c.error(controller.signal.reason);
        },
      })),
    } as unknown as DatabaseAdapter;
    const stream = await createQueryBuilder<Schema>({ adapter })
      .stream(compiled`SELECT 1`, { abortSignal: controller.signal });
    const duringRead = await stream.getReader().read().catch((e: unknown) => e);
    expect(duringRead).toMatchObject({ code: 'ABORTED', cause: reason });
  });

  it('turns failures while reading a stream into HypequeryErrors and forwards cancellation', async () => {
    const failure = Object.assign(new Error('boom mid-stream'), { code: '395' });
    let sent = 0;
    const failing = () => new ReadableStream<unknown[]>({
      pull(controller) {
        if (sent++ === 0) controller.enqueue([{ id: 1 }]);
        else controller.error(failure);
      },
    });
    const adapter: DatabaseAdapter = {
      name: 'streams',
      query: vi.fn(),
      render: (sql: string) => sql,
      stream: vi.fn(async () => failing()),
    } as unknown as DatabaseAdapter;
    const db = createQueryBuilder<Schema>({ adapter });

    const reader = (await db.stream(compiled`SELECT 1`)).getReader();
    await expect(reader.read()).resolves.toEqual({ done: false, value: [{ id: 1 }] });
    const error = await reader.read().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HypequeryError);
    expect(error).toMatchObject({ code: 'QUERY_FAILED', clickhouseCode: 395, cause: failure });

    const cancel = vi.fn();
    (adapter.stream as ReturnType<typeof vi.fn>).mockResolvedValueOnce(new ReadableStream({ cancel }));
    await (await db.stream(compiled`SELECT 1`)).cancel('stop');
    expect(cancel).toHaveBeenCalledWith('stop');
  });
});

describe('ClickHouseAdapter parameter binding', () => {
  it('renders values into SQL by default (client binding)', async () => {
    const client = mockClient();
    const adapter = new ClickHouseAdapter({ client: client as any });
    await adapter.query('SELECT * FROM t WHERE s = ?', ["it's"]);
    expect(client.query).toHaveBeenCalledWith(expect.objectContaining({ query: "SELECT * FROM t WHERE s = 'it''s'" }));
    expect(client.query.mock.calls[0]![0]).not.toHaveProperty('query_params');
  });

  it('sends values as query_params with parameterBinding: server', async () => {
    const client = mockClient();
    const adapter = new ClickHouseAdapter({ client: client as any, parameterBinding: 'server' });
    await adapter.query('SELECT * FROM t WHERE s = ? AND n = ?', ["it's", 300]);
    expect(client.query).toHaveBeenCalledWith(expect.objectContaining({
      query: 'SELECT * FROM t WHERE s = {hq_p0:String} AND n = {hq_p1:UInt16}',
      query_params: { hq_p0: "it's", hq_p1: 300 },
    }));
  });

  it('applies server binding to builder queries and streams', async () => {
    const client = mockClient([{ id: '1' }]);
    const db = createQueryBuilder<Schema>({ client: client as any, parameterBinding: 'server' });
    await db.table('events').select(['id']).where('account_id', 'eq', 9).execute();
    await db.table('events').select(['id']).where('status', 'eq', 'a').stream();
    expect(client.query.mock.calls[0]![0]).toMatchObject({
      query: 'SELECT id FROM events WHERE account_id = {hq_p0:UInt8}',
      query_params: { hq_p0: 9 },
    });
    expect(client.query.mock.calls[1]![0]).toMatchObject({
      query: 'SELECT id FROM events WHERE status = {hq_p0:String}',
      query_params: { hq_p0: 'a' },
    });
  });

  it('runs compiled statements with query_params whatever the binding mode', async () => {
    const client = mockClient();
    const db = createQueryBuilder<Schema>({ client: client as any });
    await db.query(compiled`SELECT * FROM events WHERE id = ${param('UInt64', '18446744073709551615')}`);
    expect(client.query.mock.calls[0]![0]).toMatchObject({
      query: 'SELECT * FROM events WHERE id = {hq_p0:UInt64}',
      query_params: { hq_p0: '18446744073709551615' },
      format: 'JSONEachRow',
    });
  });

  it('runs commands through client.command with connection and call settings', async () => {
    const client = mockClient();
    const adapter = new ClickHouseAdapter({ client: client as any, clickhouse_settings: { max_threads: 2 } });
    const result = await adapter.command(compiled`ALTER TABLE events DELETE WHERE id = ${5}`, { queryId: 'q' });
    expect(result).toEqual({ queryId: 'cmd-1' });
    expect(client.command).toHaveBeenCalledWith({
      query: 'ALTER TABLE events DELETE WHERE id = {hq_p0:UInt8}',
      query_params: { hq_p0: 5 },
      clickhouse_settings: { max_threads: 2 },
      query_id: 'q',
      abort_signal: undefined,
    });
  });

  it('casts tuple-typed parameters from text, since the JS client formats tuples as arrays', async () => {
    const client = mockClient();
    const adapter = new ClickHouseAdapter({ client: client as any });
    const statement = compiled`SELECT ${param('Tuple(UInt8, String)', [1, "a'b"])} AS t,
      ${param('Map(String, Tuple(UInt8, String))', { k: [2, 'x'] })} AS m,
      ${param('Nullable(JSON)', { k: 'v' })} AS j, ${param('Array(String)', ['a'])} AS xs, ${param('UInt8', 3)} AS n,
      '{hq_p0:Tuple(UInt8, String)}' AS literal`;
    await adapter.queryCompiled(statement);
    const request = client.query.mock.calls[0]![0];
    expect(request.query).toBe(`SELECT CAST({hq_p0:String}, 'Tuple(UInt8, String)') AS t,
      CAST({hq_p1:String}, 'Array(Map(String, Tuple(UInt8, String)))')[1] AS m,
      {hq_p2:Nullable(JSON)} AS j, {hq_p3:Array(String)} AS xs, {hq_p4:UInt8} AS n,
      '{hq_p0:Tuple(UInt8, String)}' AS literal`);
    expect(request.query_params).toEqual({
      hq_p0: "(1,'a''b')",
      hq_p1: "[{'k':(2,'x')}]",
      hq_p2: '{"k":"v"}',
      hq_p3: ['a'],
      hq_p4: 3,
    });
  });

  it('adds FORMAT ArrowStream after placeholders for compiled Arrow streams', async () => {
    const client = mockClient();
    client.exec.mockResolvedValue({ stream: Readable.from([]), response_headers: {} });
    const adapter = new ClickHouseAdapter({ client: client as any });
    await adapter.streamArrowCompiled(compiled`SELECT * FROM events WHERE id = ${1};`);
    expect(client.exec.mock.calls[0]![0]).toMatchObject({
      query: 'SELECT * FROM events WHERE id = {hq_p0:UInt8}\nFORMAT ArrowStream',
      query_params: { hq_p0: 1 },
    });
  });
});

describe('toHypequeryError', () => {
  it('maps aborts, connection failures and unknown errors', () => {
    expect(toHypequeryError(Object.assign(new Error('aborted'), { name: 'AbortError' })).code).toBe('ABORTED');
    expect(toHypequeryError(Object.assign(new Error('refused'), { code: 'ECONNREFUSED' })).code).toBe('CONNECTION_FAILED');
    expect(toHypequeryError(Object.assign(new Error('readonly'), { code: '164' })).code).toBe('READONLY');
    expect(toHypequeryError(Object.assign(new Error('odd'), { code: '99999' })).code).toBe('QUERY_FAILED');
    expect(toHypequeryError('boom').message).toBe('boom');
    const existing = new HypequeryError('SYNTAX_ERROR', 'x');
    expect(toHypequeryError(existing)).toBe(existing);
  });
});

describe('long IN lists', () => {
  const list = (count: number, item = '?') => Array.from({ length: count }, () => item).join(', ');
  const numbers = (count: number, from = 0) => Array.from({ length: count }, (_, i) => from + i);

  it('keeps one parameter per value below the threshold', () => {
    const statement = toCompiledStatement(`SELECT 1 WHERE id IN (${list(99)})`, numbers(99));
    expect(statement.parameters).toHaveLength(99);
  });

  it('sends a long list as one array and keeps the parameters around it', () => {
    const statement = toCompiledStatement(
      `SELECT 1 WHERE a = ? AND id NOT IN (${list(300)}) AND b = ?`,
      ['x', ...numbers(300), true],
    );
    expect(statement.sql).toBe(
      'SELECT 1 WHERE a = {hq_p0:String} AND id NOT IN {hq_p1:Array(UInt16)} AND b = {hq_p2:Bool}',
    );
    expect(statement.parameters.map(p => p.value)).toEqual(['x', numbers(300), true]);
  });

  it('splits a list that is too long for one HTTP field', () => {
    const values = numbers(20_000);
    const statement = toCompiledStatement(`SELECT 1 WHERE id IN (${list(20_000)})`, values);
    expect(statement.sql).toMatch(/^SELECT 1 WHERE id IN arrayConcat\(\{hq_p0:Array\(UInt16\)\}, .*\)$/);
    expect(statement.parameters.length).toBeLessThan(20);
    expect(statement.parameters.flatMap(p => p.value)).toEqual(values);
    for (const { value } of statement.parameters) {
      expect(encodeURIComponent(JSON.stringify(value)).length).toBeLessThan(128 * 1024);
    }
  });

  it('chooses one type that holds every value', () => {
    const typeOf = (extra: unknown[]) => {
      const values = [...numbers(100), ...extra];
      return toCompiledStatement(`x IN (${list(values.length)})`, values).parameters[0]!.type;
    };
    expect(typeOf([])).toBe('Array(UInt8)');
    expect(typeOf([-1])).toBe('Array(Int8)');
    expect(typeOf([-1, 200])).toBe('Array(Int16)');
    expect(typeOf([null])).toBe('Array(Nullable(UInt8))');
    expect(typeOf([2.5])).toBe('Array(Float64)');
    expect(typeOf([18446744073709551615n])).toBe('Array(UInt64)');
    expect(typeOf([-1, 18446744073709551615n])).toBe('Array(Int128)');
  });

  it('sends large integers in an array as bigint, which the client leaves unquoted', () => {
    const values = [...numbers(100), 18446744073709551615n];
    const { parameters } = toCompiledStatement(`x IN (${list(101)})`, values);
    expect((parameters[0]!.value as unknown[]).at(-1)).toBe(18446744073709551615n);
  });

  it('binds values one by one when no single type matches the same rows', () => {
    for (const extra of ['text', true, new Date(0)]) {
      const values = [...numbers(100), extra];
      expect(toCompiledStatement(`x IN (${list(101)})`, values).parameters).toHaveLength(101);
    }
    const unsafe = [...numbers(100), 2.5, 9007199254740993n];
    expect(toCompiledStatement(`x IN (${list(102)})`, unsafe).parameters).toHaveLength(102);
  });

  it('sends a long tuple list as an array of tuples', () => {
    const rows = numbers(100).flatMap(i => [i, `s${i}`]);
    const statement = toCompiledStatement(`(a, b) GLOBAL IN (${list(100, '(?, ?)')}) AND c = ?`, [...rows, 1]);
    expect(statement.sql).toBe(
      '(a, b) GLOBAL IN {hq_p0:Array(Tuple(UInt8, String))} AND c = {hq_p1:UInt8}',
    );
    expect((statement.parameters[0]!.value as unknown[])[1]).toEqual([1, 's1']);
  });

  it('recognises lists written across lines or without a space after IN', () => {
    const multiline = `x IN (\n  ${list(100)}\n) AND y IN(${list(100)})`;
    expect(toCompiledStatement(multiline, [...numbers(100), ...numbers(100)]).sql)
      .toBe('x IN {hq_p0:Array(UInt8)} AND y IN {hq_p1:Array(UInt8)}');
    const tuples = `(a, b) IN((\n?, ?), ${list(99, '(?, ?)')}\n)`;
    expect(toCompiledStatement(tuples, numbers(200)).sql)
      .toBe('(a, b) IN {hq_p0:Array(Tuple(UInt8, UInt8))}');
    expect(toCompiledStatement(`x IN(${list(20_000)})`, numbers(20_000)).sql).toMatch(/^x IN arrayConcat\(/);
  });

  it('binds a tuple too large for one HTTP field by column', () => {
    const large = 'a'.repeat(70 * 1024);
    const rows: unknown[] = numbers(100).flatMap(i => [`k${i}`, `s${i}`]);
    rows.splice(100, 4, large, large, large, null);
    const { sql, parameters } = toCompiledStatement(`(a, b) IN (${list(100, '(?, ?)')})`, rows);
    const type = 'Array(Tuple(String, Nullable(String)))';
    expect(sql).toBe(`(a, b) IN arrayConcat({hq_p0:${type}}, [({hq_p1:String}, {hq_p2:Nullable(String)})], `
      + `[({hq_p3:String}, NULL)], {hq_p4:${type}})`);
    expect(parameters.slice(1, 4).map(p => p.value)).toEqual([large, large, large]);
  });

  it('leaves other long placeholder runs alone', () => {
    const values = numbers(120);
    for (const sql of [`SELECT [${list(120)}]`, `SELECT f(${list(120)})`, `x IN (${list(119)}, ? + 1)`]) {
      expect(toCompiledStatement(sql, values).parameters).toHaveLength(120);
    }
  });

  it('runs on an adapter that only takes positional parameters', () => {
    const statement = toCompiledStatement(`x IN (${list(100)})`, numbers(100));
    expect(toPositionalStatement(statement).sql).toBe("x IN CAST(?, 'Array(UInt8)')");
  });
});
