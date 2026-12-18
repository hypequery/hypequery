import {
  compiled,
  createQueryBuilder,
  param,
  toCompiledStatement,
  HypequeryError,
  type CommandResultSummary,
  type CompiledStatement,
  type DatabaseAdapter,
  type HypequeryErrorCode,
  type ParameterBinding,
  type TypedParameter,
} from '../src/index.js';

type Assert<T extends true> = T;
type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends
  (<T>() => T extends B ? 1 : 2)
    ? true
    : false;

interface Schema {
  events: { id: 'UInt64'; status: 'String' };
}

const db = createQueryBuilder<Schema>({ url: 'http://localhost:8123', parameterBinding: 'server' });

// @ts-expect-error parameterBinding only accepts 'client' or 'server'
createQueryBuilder<Schema>({ url: 'http://localhost:8123', parameterBinding: 'native' });

createQueryBuilder<Schema>({ url: 'http://localhost:8123', settingsPolicy: { mode: 'warn', allow: ['custom'] } });

// @ts-expect-error settingsPolicy mode is 'warn' or 'enforce'
createQueryBuilder<Schema>({ url: 'http://localhost:8123', settingsPolicy: { mode: 'off' } });

type _Binding = Assert<Equal<ParameterBinding, 'client' | 'server'>>;

const fromBuilder = db.table('events').select(['id']).where('status', 'eq', 'a').compile();
type _FromBuilder = Assert<Equal<typeof fromBuilder, CompiledStatement>>;

const typed = param('UInt64', 42);
type _Typed = Assert<Equal<typeof typed, TypedParameter<number>>>;

const fromTemplate = compiled`SELECT id FROM events WHERE id = ${typed} AND status = ${'a'}`;
type _FromTemplate = Assert<Equal<typeof fromTemplate, CompiledStatement>>;

const fromPositional = toCompiledStatement('SELECT ?', [1], { operation: 'command' });
type _FromPositional = Assert<Equal<typeof fromPositional, CompiledStatement>>;

async function assertExecution() {
  const rows = await db.query<{ id: string }>(fromTemplate, { queryId: 'q' });
  type _Rows = Assert<Equal<typeof rows, { id: string }[]>>;

  const stream = await db.stream<{ id: string }>(fromBuilder);
  type _Stream = Assert<Equal<typeof stream, ReadableStream<{ id: string }[]>>>;

  const arrow = await db.streamArrow(fromBuilder);
  type _Arrow = Assert<Equal<typeof arrow, ReadableStream<Uint8Array>>>;

  const command = await db.command(compiled`OPTIMIZE TABLE events FINAL`);
  type _Command = Assert<Equal<typeof command, CommandResultSummary>>;

  // @ts-expect-error db.query takes a compiled statement, not a SQL string
  await db.query('SELECT 1');
}

function assertErrors(error: unknown) {
  if (error instanceof HypequeryError) {
    type _Code = Assert<Equal<typeof error.code, HypequeryErrorCode>>;
    const ch: number | undefined = error.clickhouseCode;
    void ch;
  }
}

// 2.x callers that forward an optional HAVING argument keep compiling.
function havingWrapper(condition: string, params?: any[]) {
  return db.table('events').groupBy(['status']).having(condition, params);
}
havingWrapper('count() > 1');
db.table('events').groupBy(['status']).having('count() > ?', [1]);
db.table('events').groupBy(['status']).having('count() > 1', undefined);

// A positional-only adapter stays valid: every compiled capability is optional.
const positionalOnly: DatabaseAdapter = {
  name: 'positional',
  async query<T>() {
    return [] as T[];
  },
};
createQueryBuilder<Schema>({ adapter: positionalOnly });

void assertExecution;
void assertErrors;
