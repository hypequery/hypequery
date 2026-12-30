#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
WORKDIR="$(mktemp -d)"
trap 'rm -rf "$WORKDIR"' EXIT

pnpm --dir "$ROOT_DIR" exec turbo run build --filter=@hypequery/clickhouse >/dev/null
(
  cd "$ROOT_DIR/packages/clickhouse"
  npm pack --silent --ignore-scripts --pack-destination "$WORKDIR" >/dev/null
)

cat > "$WORKDIR/package.json" <<'JSON'
{ "private": true, "type": "module" }
JSON

(
  cd "$WORKDIR"
  # Keep declarations independent of workspace links; provide the optional web
  # peer so its absence cannot mask a Node ESM declaration resolution failure.
  npm install --ignore-scripts --no-package-lock ./hypequery-clickhouse-*.tgz \
    @clickhouse/client-web@1.23.1 @types/node@18.19.80 >/dev/null
)

cat > "$WORKDIR/tsconfig.json" <<'JSON'
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "strict": true,
    "skipLibCheck": false,
    "noEmit": true,
    "types": ["node"],
    "lib": ["ES2022", "ESNext.Disposable"]
  },
  "include": ["consumer.ts"]
}
JSON

cat > "$WORKDIR/consumer.ts" <<'TS'
import { compiled, createQueryBuilder, param, type CompiledStatement, type QueryEvent } from '@hypequery/clickhouse';

const db = createQueryBuilder<{ events: { id: 'UInt32' } }>({
  url: 'http://localhost:8123',
  onQuery: (event: QueryEvent) => void event.sql,
});
const selected = db.table('events').select(['id']);
const statement: CompiledStatement = selected.compile();
const rows: Promise<{ id: number }[]> = db.query<{ id: number }>(compiled`SELECT id FROM events WHERE id = ${param('UInt32', 1)}`);
void [statement, rows];

// These must retain their real signatures rather than silently becoming any.
// @ts-expect-error a statement comes from compiled`...` or compile()
void db.query(123);
// @ts-expect-error 3.0 removed rawQuery
void db.rawQuery;
TS

node "$ROOT_DIR/node_modules/typescript/bin/tsc" --project "$WORKDIR/tsconfig.json"
node "$ROOT_DIR/node_modules/typescript/bin/tsc" --project "$WORKDIR/tsconfig.json" \
  --module Node16 --moduleResolution Node16

echo 'ClickHouse packed NodeNext / Node16 consumer smoke passed'
