import type { Metadata } from 'next';
import { ClickhousePillarPage } from '@/components/clickhouse-pillar-page';
import { absoluteUrl, ogImage } from '@/lib/site';

export const metadata: Metadata = {
  title: 'ClickHouse ORM: Typed Queries in TypeScript',
  description:
    'ClickHouse ORM options compared: clickhouse-orm for Node and Python, GORM, and why TypeORM, Prisma and Drizzle have no ClickHouse driver.',
  alternates: { canonical: absoluteUrl('/clickhouse-orm') },
  openGraph: {
    images: ogImage('ORM for ClickHouse in TypeScript'),
    type: 'website',
    url: absoluteUrl('/clickhouse-orm'),
    title: 'ClickHouse ORM: Typed Queries in TypeScript | hypequery',
    description:
      'Generate TypeScript types from your live ClickHouse schema in one command, then write fully typed queries and APIs. No migrations, no remodeling.',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'ClickHouse ORM: Typed Queries in TypeScript | hypequery',
    description:
      'Generate TypeScript types from your live ClickHouse schema in one command, then write fully typed queries and APIs.',
  },
};

const generateCode = `# generate TypeScript types from your live ClickHouse schema
npx @hypequery/cli generate --output ./src/schema.ts

# schema.ts (excerpt):
# export interface IntrospectedSchema {
#   orders: {
#     'id': "UUID";
#     'total': "Decimal(18, 4)";
#     'status': "LowCardinality(String)";
#     'created_at': "DateTime";
#     'tenant_id': "String";
#   };
# }
#
# export interface OrdersRecord {
#   'id': string;
#   'total': number;
#   'status': string;
#   'created_at': string;
#   'tenant_id': string;
# }`;

const queryCode = `import { createQueryBuilder } from '@hypequery/clickhouse';
import type { IntrospectedSchema } from './schema';

const db = createQueryBuilder<IntrospectedSchema>({
  host: process.env.CLICKHOUSE_HOST!,
  username: process.env.CLICKHOUSE_USERNAME!,
  password: process.env.CLICKHOUSE_PASSWORD!,
  database: process.env.CLICKHOUSE_DATABASE!,
});

// typed: autocomplete on table names, column names, and return values
const orders = await db
  .table('orders')
  .select(['id', 'total', 'created_at'])
  .where('tenant_id', 'eq', tenantId)
  .where('status', 'eq', 'completed')
  .orderBy('created_at', 'DESC')
  .limit(100)
  .execute();
// orders: { id: string; total: number; created_at: string }[]`;

export default function ClickHouseOrmPage() {
  return (
    <ClickhousePillarPage
      leadPage="/clickhouse-orm"
      eyebrow="ClickHouse ORM"
      title="The closest thing to an ORM for ClickHouse"
      description="TypeORM, Prisma and Drizzle have no ClickHouse driver. The packages actually named clickhouse-orm (one on npm, one on PyPI) and GORM's ClickHouse driver map model classes to tables. Most TypeScript teams want something else: types generated from the tables they already have, and typed, composable queries. hypequery is built for that."
      primaryCta={{ href: '/docs/quick-start', label: 'Start with hypequery' }}
      secondaryCta={{ href: '/clickhouse-schema', label: 'See schema generation' }}
      comparisonMatrix={{
        eyebrow: 'ClickHouse ORM options',
        title: 'Every ClickHouse ORM option, compared',
        description:
          'Model-first ORMs define tables in code and create or sync them. hypequery works the other way round: it reads the schema you already have and types your queries from it.',
        columns: [
          { label: 'clickhouse-orm (npm)' },
          { label: 'clickhouse-orm (PyPI)' },
          { label: 'GORM ClickHouse driver' },
          { label: 'TypeORM, Prisma, Drizzle' },
          { label: 'hypequery', highlight: true },
        ],
        rows: [
          {
            label: 'Language',
            cells: ['Node.js, with TypeScript types', 'Python', 'Go', 'TypeScript', 'TypeScript, plus a Python SDK'],
          },
          {
            label: 'ClickHouse support',
            cells: [
              'Yes, over HTTP through the community `clickhouse` package',
              'Yes, a maintained fork of `infi.clickhouse_orm`',
              'Yes, `gorm.io/driver/clickhouse`',
              'No ClickHouse driver in any of the three',
              'Yes, on the official `@clickhouse/client`',
            ],
          },
          {
            label: 'Where the schema comes from',
            cells: [
              'Models you define in code; `autoSync` can create tables and add fields',
              'Model classes you define in code; it creates the tables',
              'Go structs; `AutoMigrate` creates and alters tables',
              'Not applicable',
              'Generated from your live database with `npx @hypequery/cli generate`',
            ],
          },
          {
            label: 'Queries',
            cells: [
              'Model methods such as `find` and `create`',
              'Querysets on model classes',
              'GORM chain methods',
              'Not applicable',
              'Typed builder with joins, CTEs and raw SQL, plus typed HTTP APIs and React hooks',
            ],
          },
          {
            label: 'Latest release',
            cells: ['3.0.2, Jan 2023', '4.0.0, Sep 2026', 'v0.7.0, May 2025', 'Not applicable', '2.15.3, Nov 2026'],
          },
        ],
        footnote: 'Release dates checked on npm, PyPI and the Go module proxy in December 2026.',
      }}
      problems={[
        {
          title: 'Transactional ORMs are the wrong abstraction for ClickHouse',
          copy:
            'Prisma and Drizzle model rows, relationships, and transactions. ClickHouse is columnar, append-optimised, and designed for aggregations over billions of rows rather than joins and foreign keys. Forcing a relational ORM onto it produces awkward code and missing features.',
        },
        {
          title: 'Kysely and generic query builders do not understand ClickHouse types',
          copy:
            'Kysely is excellent for Postgres. For ClickHouse it needs adapting: DateTime returns as a string, UInt64 returns as a string, Nullable works differently. You end up hand-writing type mappings that drift from reality.',
        },
        {
          title: 'Most teams searching for a ClickHouse ORM actually need a reusable query layer',
          copy:
            'The official client gives you connectivity, not structure. Once ClickHouse powers app features, teams usually need generated types, reusable queries, and typed delivery paths rather than entity mapping.',
        },
      ]}
      solutionSection={{
        eyebrow: 'How hypequery works',
        title: 'Schema-first types and composable queries for ClickHouse',
        description:
          'hypequery introspects your live ClickHouse schema and generates a TypeScript interface for every table and column with the right ClickHouse-to-TypeScript mappings. You then build queries with a fluent builder that stays close to real ClickHouse usage.',
        bullets: [
          'Schema types generated from your live ClickHouse database instead of written by hand',
          'Correct runtime mappings: DateTime→string, UInt64→string, Nullable→T|null',
          'Composable query builder with typed filters, joins, CTEs, and raw SQL escape hatches',
          'Same query definition runs inline, over HTTP, or as a React hook',
          'OpenAPI docs generated automatically from query definitions',
        ],
        codePanel: {
          eyebrow: 'Step 1',
          title: 'Generate types from your ClickHouse schema',
          description:
            'One command introspects your live ClickHouse instance and outputs a TypeScript interface for every table. This is what makes the query builder fully typed without hand-maintaining interfaces.',
          code: generateCode,
        },
      }}
      implementationSection={{
        eyebrow: 'Step 2',
        title: 'Build typed queries from generated schema',
        description:
          'The query builder uses the generated schema so table names, column names, and result shapes stay typed. Autocomplete works, refactors are safer, and the schema stays in sync by re-running generate.',
        paragraphs: [
          'This is the ORM-like experience for ClickHouse, but without pretending ClickHouse behaves like Postgres.',
          'If you want the fastest proof, generate types from your own schema and write one real query. That will tell you more than another comparison table.',
        ],
        codePanel: {
          eyebrow: 'Step 2',
          title: 'Typed queries from generated schema',
          description:
            'Autocomplete on table names and column names. Return types inferred from the schema. No hand-written interfaces, no silent drift when columns change.',
          code: queryCode,
        },
      }}
      searchIntentCards={[
        {
          title: 'Is there an ORM for ClickHouse in TypeScript?',
          copy:
            'The npm package clickhouse-orm defines models in code and can sync tables, but its last release was in January 2023. There is no Prisma or Drizzle for ClickHouse. hypequery is the maintained, schema-driven alternative: types come from your live database and queries are fully typed.',
        },
        {
          title: 'Does Prisma support ClickHouse?',
          copy:
            'Prisma does not support ClickHouse. hypequery gives you the same schema-first experience without needing a relational data model. You generate types from your database, build typed queries, and get autocomplete.',
        },
        {
          title: 'Does Drizzle support ClickHouse?',
          copy:
            'Drizzle does not support ClickHouse. hypequery is the TypeScript-first ClickHouse alternative, with schema generation, a composable query builder, and typed HTTP APIs designed for analytics-heavy applications.',
        },
        {
          title: 'Does TypeORM support ClickHouse?',
          copy:
            'TypeORM does not support ClickHouse, and its entity and decorator model is built for transactional row stores. The usual setup keeps TypeORM on Postgres or MySQL and uses hypequery for the ClickHouse side, with types generated from the live schema.',
        },
        {
          title: 'Type-safe ClickHouse queries without hand-written interfaces',
          copy:
            'The useful part of the ORM promise is that types come from the database. hypequery gives you exactly that for ClickHouse.',
        },
      ]}
      sources={[
        { href: 'https://www.npmjs.com/package/clickhouse-orm', label: 'clickhouse-orm on npm' },
        { href: 'https://pypi.org/project/clickhouse-orm/', label: 'clickhouse-orm on PyPI' },
        { href: 'https://github.com/go-gorm/clickhouse', label: 'GORM ClickHouse driver' },
        { href: 'https://github.com/ClickHouse/clickhouse-js', label: 'Official ClickHouse JS client' },
      ]}
      readingLinks={[
        {
          href: '/clickhouse-query-builder',
          title: 'ClickHouse Query Builder',
          description: 'The full composable query builder, covering filters, aggregations, joins, CTE helpers, and practical escape hatches.',
        },
        {
          href: '/compare/hypequery-vs-clickhouse-client',
          title: 'hypequery vs @clickhouse/client',
          description: 'What you gain moving from raw queries to a typed, structured analytics layer.',
        },
        {
          href: '/compare/hypequery-vs-drizzle',
          title: 'hypequery vs Drizzle',
          description: 'Drizzle ORM has no ClickHouse driver. What to use instead, and where each tool fits.',
        },
        {
          href: '/blog/does-prisma-support-clickhouse',
          title: 'Does Prisma support ClickHouse?',
          description: 'Why Prisma has no ClickHouse connector, and the options TypeScript teams use instead.',
        },
        {
          href: '/compare/hypequery-vs-typeorm',
          title: 'hypequery vs TypeORM',
          description: 'TypeORM has no ClickHouse driver. How teams run TypeORM on Postgres next to a ClickHouse query layer.',
        },
        {
          href: '/compare/hypequery-vs-raw-sql',
          title: 'hypequery vs raw SQL strings',
          description: 'When a hand-written SQL string is the right call, and when schema drift makes a typed builder worth it.',
        },
        {
          href: '/compare/hypequery-vs-clickhouse-connect',
          title: 'hypequery vs clickhouse-connect',
          description: 'The Python side: the official driver for raw SQL and inserts, hypequery for shared, typed measures.',
        },
        {
          href: '/blog/query-builder-vs-orm-clickhouse',
          title: 'Query builder vs ORM for ClickHouse',
          description: 'Why a query builder fits ClickHouse analytics better than a transactional ORM.',
        },
        {
          href: '/clickhouse-schema',
          title: 'ClickHouse schema generation',
          description: 'How the schema introspection and type generation process works in detail.',
        },
      ]}
      relatedPillars={[
        { href: '/clickhouse', label: 'ClickHouse with TypeScript and Python' },
        { href: '/clickhouse-sqlalchemy', label: 'ClickHouse SQLAlchemy' },
        { href: '/clickhouse-typescript', label: 'ClickHouse TypeScript' },
        { href: '/clickhouse-query-builder', label: 'ClickHouse Query Builder' },
        { href: '/clickhouse-schema', label: 'ClickHouse Schema' },
        { href: '/clickhouse-api', label: 'ClickHouse REST API' },
        { href: '/clickhouse-semantic-layer', label: 'ClickHouse Semantic Layer' },
      ]}
      nextStep={{
        eyebrow: 'Next step',
        title: 'Generate schema types and start with hypequery on a real ClickHouse query',
        description:
          'Run schema generation against your ClickHouse instance, then build your first typed query. This is the fastest way to prove the ORM-like workflow on your real schema.',
        primaryCta: { href: '/docs/quick-start', label: 'Start with hypequery' },
        secondaryCta: { href: '/clickhouse-schema', label: 'See schema generation' },
      }}
    />
  );
}
