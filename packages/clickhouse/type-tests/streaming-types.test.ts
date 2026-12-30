import { createQueryBuilder } from '../src/core/query-builder.js';

type Assert<T extends true> = T;
type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends
  (<T>() => T extends B ? 1 : 2)
    ? true
    : false;

interface Schema {
  events: { id: 'UInt32'; name: 'String' };
}

const db = createQueryBuilder<Schema>({ url: 'http://localhost:8123' });

async function assertStreams() {
  const rows = await db.table('events').select(['id']).stream();
  type _Rows = Assert<Equal<typeof rows, ReadableStream<{ id: number }[]>>>;

  const arrow = await db.table('events').select(['id']).streamArrow({ abortSignal: new AbortController().signal });
  type _Arrow = Assert<Equal<typeof arrow, ReadableStream<Uint8Array>>>;

  const raw = await db.datasetStatements.stream<{ id: number }>('SELECT id FROM events WHERE id = ?', [1], { queryId: 'q' });
  type _Raw = Assert<Equal<typeof raw, ReadableStream<{ id: number }[]>>>;

  const rawArrow = await db.datasetStatements.streamArrow('SELECT id FROM events');
  type _RawArrow = Assert<Equal<typeof rawArrow, ReadableStream<Uint8Array>>>;

  // @ts-expect-error parameters are an array
  await db.datasetStatements.streamArrow('SELECT ?', 1);
}

void assertStreams;

// Arrow compression is an adapter option, alongside integerJsonEncoding.
createQueryBuilder<Schema>({ url: 'http://localhost:8123', arrowCompression: 'server-default' });
createQueryBuilder<Schema>({ url: 'http://localhost:8123', arrowCompression: 'none', integerJsonEncoding: 'server-default' });
// @ts-expect-error only 'none' and 'server-default' are accepted
createQueryBuilder<Schema>({ url: 'http://localhost:8123', arrowCompression: 'lz4_frame' });
