import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import ts from 'typescript';
import { applyEdits } from './findings.js';
import { EXPORT_RULES, MEMBER_RULES, MODULE_RULES, OPTION_RULES, SCRIPT_RULES } from './rules.js';
import { scanProject } from './scan-project.js';
import { createTestProject } from './test-project.js';

const TSCONFIG = JSON.stringify({
  compilerOptions: { strict: true, target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', jsx: 'react-jsx', types: [] },
  include: ['src'],
});
const DB = `
import { createQueryBuilder } from '@hypequery/clickhouse';
interface Schema { orders: { id: 'Int32'; amount: 'Float64'; country: 'String' } }
export const db = createQueryBuilder<Schema>({ url: 'http://localhost:8123' });
`;

const projects: string[] = [];
afterEach(() => { for (const root of projects.splice(0)) rmSync(root, { recursive: true, force: true }); });

function project(files: Record<string, string>) {
  const root = createTestProject({ 'tsconfig.json': TSCONFIG, ...files });
  projects.push(root);
  return root;
}
function scan(files: Record<string, string>) {
  const root = project(files);
  return scanProject(root, ts).findings.map(({ file, line, api, rule, edit }) => ({
    at: `${path.relative(root, file)}:${line}`, api, rule, fixable: edit !== undefined,
  }));
}
/** The deprecated names found in one file that has `db` in scope. */
const apis = (body: string) => scan({ 'src/db.ts': DB, 'src/a.ts': `import { db } from './db';\n${body}` }).map(finding => finding.api);

describe('scanProject', () => {
  it('reports each deprecated query-builder method at its call, across files', () => {
    expect(scan({
      'src/db.ts': DB,
      'src/report.ts': `import { db } from './db';
const query = db.table('orders').sum('amount', 'total').groupBy('country');
query.raw('total > 10');
query.having('total > ?', [10]);
query.toSQLWithParams();
query.getConfig();
await db.rawQuery('SELECT 1');
await db.rawStream('SELECT 1');
await db.rawArrowStream('SELECT 1');
`,
    })).toEqual([
      { at: 'src/report.ts:3', api: 'raw', rule: 'clickhouse-raw-having', fixable: true },
      { at: 'src/report.ts:4', api: 'having', rule: 'clickhouse-positional-having', fixable: false },
      { at: 'src/report.ts:5', api: 'toSQLWithParams', rule: 'clickhouse-sql-with-params', fixable: false },
      { at: 'src/report.ts:6', api: 'getConfig', rule: 'clickhouse-get-config', fixable: false },
      { at: 'src/report.ts:7', api: 'rawQuery', rule: 'clickhouse-raw-query', fixable: false },
      { at: 'src/report.ts:8', api: 'rawStream', rule: 'clickhouse-raw-stream', fixable: false },
      { at: 'src/report.ts:9', api: 'rawArrowStream', rule: 'clickhouse-raw-stream', fixable: false },
    ]);
  });

  it('ignores the supported forms and unrelated code with the same names', () => {
    expect(apis(`
import { raw, param } from '@hypequery/clickhouse';
db.table('orders').sum('amount', 'total').groupBy('country').havingRaw('total > 1').having('total > 1');
db.table('orders').select([raw('1')]);
param;
const other = { raw: (x: string) => x, getConfig: () => ({}), rawQuery: () => 1, metric: () => 2 };
other.raw('x'); other.getConfig(); other.rawQuery(); other.metric();
const server = { host: 'localhost', metrics: {}, backend: 1 };
fetch('/x', { host: 'a' } as RequestInit); server;
`)).toEqual([]);
  });

  it('reports imports where they are used, through aliases, namespaces and re-exports', () => {
    expect(scan({
      'src/a.ts': `import { escapeValue as esc, logger, type DatasetQuery } from '@hypequery/clickhouse';
import * as ch from '@hypequery/clickhouse';
esc('x');
ch.ClickHouseConnection;
const local = (logger: string) => logger;
export type Q = DatasetQuery<any>;
`,
      'src/b.ts': `export { substituteParameters } from '@hypequery/clickhouse';
export * from '@hypequery/clickhouse/datasets';
const cli = await import('@hypequery/clickhouse/cli');
`,
    }).map(({ at, api }) => `${at} ${api}`)).toEqual([
      'src/a.ts:1 logger',
      'src/a.ts:3 escapeValue',
      'src/a.ts:4 ClickHouseConnection',
      'src/a.ts:6 DatasetQuery',
      'src/b.ts:1 substituteParameters',
      'src/b.ts:2 @hypequery/clickhouse/datasets',
      'src/b.ts:3 @hypequery/clickhouse/cli',
    ]);
  });

  it('reads a computed key by its value, not the variable name', () => {
    expect(apis(`
import * as datasets from '@hypequery/datasets';
const sum = 'measure' as const;
datasets[sum].sum('amount');
const key = 'createInMemoryBackend';
datasets[key]({});
const rawQuery = 'table' as const;
db[rawQuery]('orders');
const method = 'rawQuery' as const;
db[method]('SELECT 1');
declare const unknown: string;
(datasets as Record<string, unknown>)[unknown];
`)).toEqual(['createInMemoryBackend', 'rawQuery']);
  });

  it('reports metrics in datasets, serve and react, and the backend option', () => {
    expect(scan({
      'src/datasets.ts': `import { dataset, dimension, measure, createDatasetClient, createInMemoryBackend, publishDatasets } from '@hypequery/datasets';
export const Orders = dataset('orders', {
  source: 'orders', dimensions: { country: dimension.string() }, measures: { revenue: measure.sum('amount') },
});
export const revenue = Orders.metric('revenue', { measure: 'revenue' });
export const client = createDatasetClient({ backend: createInMemoryBackend({}) });
export const published = publishDatasets().publish(Orders, { metrics: { revenue } });
`,
      'src/api.ts': `import { createAPI } from '@hypequery/serve';
import { db } from './db';
import { revenue } from './datasets';
export const api = createAPI({ queryBuilder: db, metrics: { revenue } });
`,
      'src/db.ts': DB,
      'src/ui.tsx': `import { createAnalyticsHooks } from '@hypequery/react';
export const { useMetric, useDataset } = createAnalyticsHooks<any>({ baseUrl: '/api' });
export const Total = () => { useMetric('revenue', {}); return null; };
`,
    }).map(({ at, api }) => `${at} ${api}`)).toEqual([
      'src/api.ts:4 metrics',
      'src/datasets.ts:5 metric',
      'src/datasets.ts:6 backend',
      'src/datasets.ts:6 createInMemoryBackend',
      'src/datasets.ts:7 metrics',
      'src/ui.tsx:3 useMetric',
    ]);
  });

  it('renames host only where nothing else can set the connection url', () => {
    expect(scan({
      'src/a.ts': `import { createQueryBuilder, type ClickHouseConfig } from '@hypequery/clickhouse';
const host = 'http://localhost:8123';
createQueryBuilder({ host, username: 'u' });
createQueryBuilder({ host: process.env.CH });
createQueryBuilder({ host, url: host });
const shared = { username: 'u' };
createQueryBuilder({ ...shared, host });
const config = { host };
createQueryBuilder(config);
export const typed: ClickHouseConfig = { host };
declare const process: { env: Record<string, string> };
`,
    })).toEqual([
      { at: 'src/a.ts:3', api: 'host', rule: 'clickhouse-host', fixable: true },
      { at: 'src/a.ts:4', api: 'host', rule: 'clickhouse-host', fixable: true },
      { at: 'src/a.ts:5', api: 'host', rule: 'clickhouse-host', fixable: false },
      { at: 'src/a.ts:7', api: 'host', rule: 'clickhouse-host', fixable: false },
      { at: 'src/a.ts:9', api: 'host', rule: 'clickhouse-host', fixable: false },
      { at: 'src/a.ts:10', api: 'host', rule: 'clickhouse-host', fixable: true },
    ]);
  });

  it('rewrites to code that compiles to the same SQL, and a second run changes nothing', async () => {
    const root = project({
      'src/report.ts': `import { createQueryBuilder } from '@hypequery/clickhouse';
const host = 'http://localhost:8123';
const db = createQueryBuilder<any>({ host });
export const sql = db.table('orders').sum('amount', 'total').groupBy('country')
  .raw('total > 10') // keep this comment
  .raw('total < 90').toSQL();
export const bracket = db.table('orders').sum('amount', 'total').groupBy('country')['raw']('total > 1').toSQL();
`,
    });
    const file = path.join(root, 'src/report.ts');
    const load = async (name: string) => {
      const output = path.join(root, name);
      writeFileSync(output, ts.transpile(readFileSync(file, 'utf8'), { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext }));
      return { ...(await import(/* @vite-ignore */ pathToFileURL(output).href)) } as Record<string, string>;
    };
    const before = await load('before.mjs');
    rmSync(path.join(root, 'before.mjs'));

    const edits = scanProject(root, ts).findings.flatMap(finding => finding.edit ?? []);
    expect(edits).toHaveLength(3);
    writeFileSync(file, applyEdits(readFileSync(file, 'utf8'), edits));
    const text = readFileSync(file, 'utf8');
    expect(text).toContain('createQueryBuilder<any>({ url: host })');
    expect(text).toContain(".havingRaw('total > 10') // keep this comment");

    const after = await load('after.mjs');
    rmSync(path.join(root, 'after.mjs'));
    expect(after).toEqual(before);
    expect(after.sql).toContain('HAVING');
    expect(scanProject(root, ts).findings.map(finding => [finding.api, finding.edit])).toEqual([['raw', undefined]]);
  });

  it('scans files outside tsconfig, plain JavaScript, nested projects and package scripts once each', () => {
    expect(scan({
      'src/db.ts': DB,
      'scripts/report.mjs': "import { createQueryBuilder } from '@hypequery/clickhouse';\ncreateQueryBuilder({ host: 'http://x' }).rawQuery('SELECT 1');\n",
      'packages/web/tsconfig.json': TSCONFIG,
      'packages/web/src/a.ts': "import { logger } from '@hypequery/clickhouse';\nlogger;\n",
      'package.json': '{\n  "name": "fixture",\n  "scripts": {\n    "types": "hypequery-generate-types && tsc"\n  }\n}\n',
      'dist/a.js': "import { logger } from '@hypequery/clickhouse';\nlogger;\n",
    }).map(({ at, api }) => `${at} ${api}`)).toEqual([
      'package.json:4 hypequery-generate-types',
      'packages/web/src/a.ts:2 logger',
      'scripts/report.mjs:2 host',
      'scripts/report.mjs:2 rawQuery',
    ]);
  });

  it('still reports imports when the packages are not installed, and names what it could not read', () => {
    const root = project({ 'src/a.ts': "import { logger } from '@hypequery/clickhouse';\nlogger;\n" });
    rmSync(path.join(root, 'node_modules'), { recursive: true });
    const result = scanProject(root, ts);
    expect(result.findings.map(finding => finding.api)).toEqual(['logger']);
    expect(result.unresolved).toEqual(['@hypequery/clickhouse']);
  });

  it('names datasets exports 1.0 moves or removes, without needing their deprecation tag', () => {
    const findings = scan({ 'src/a.ts': `import { buildDatasetInputSchema, dataset, sum } from '@hypequery/datasets';
export const used = [buildDatasetInputSchema, dataset, sum];
` });
    expect(findings.map(({ api, rule }) => [api, rule])).toEqual([
      ['buildDatasetInputSchema', 'datasets-schemas-entry'],
      ['sum', 'datasets-metric'],
    ]);
  });

  it('reports an API it has no rule for from the installed @deprecated tag', () => {
    const [finding] = scanProject(project({
      'src/a.ts': "import { createMCPServer } from '@hypequery/mcp';\ncreateMCPServer;\n",
    }), ts).findings;
    expect(finding).toMatchObject({ rule: 'deprecated', api: 'createMCPServer', line: 2 });
    expect(finding!.replacement).toContain('createMCPExecutor');
  });

  it('names only exports, members and options that exist', async () => {
    const root = project({ 'src/a.ts': '' });
    const read = (pkg: string, file: string) => readFileSync(path.join(root, 'node_modules/@hypequery', pkg, 'dist', file), 'utf8');
    for (const key of EXPORT_RULES.keys()) {
      const [module, name] = key.split('#') as [string, string];
      expect(read(module.split('/')[1]!, 'index.d.ts'), key).toMatch(new RegExp(`\\b${name}\\b`));
    }
    expect([...MODULE_RULES.values(), ...EXPORT_RULES.values(), ...MEMBER_RULES, ...OPTION_RULES, ...SCRIPT_RULES.values()]
      .every(rule => rule.replacement.length > 0 && rule.removedIn.length > 0)).toBe(true);
  });
});
