import type { Metadata } from 'next';
import { ClickhousePillarPage } from '@/components/clickhouse-pillar-page';
import { absoluteUrl, ogImage } from '@/lib/site';

export const metadata: Metadata = {
  title: 'ClickHouse ORM: Typed Queries in TypeScript',
  description:
    'An ORM-style workflow built for ClickHouse: generate TypeScript types from your live schema in one command, then write fully typed queries and APIs.',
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
      description="Most teams searching for an ORM for ClickHouse are not looking for relations or migrations. They want generated types, query composition, and a way to reuse analytics logic without hand-maintaining interfaces. Prisma, Drizzle, and TypeORM were built for transactional databases. hypequery is built for ClickHouse."
      primaryCta={{ href: '/docs/quick-start', label: 'Start with hypequery' }}
      secondaryCta={{ href: '/clickhouse-schema', label: 'See schema generation' }}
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
            'There is no Prisma or Drizzle for ClickHouse, because the data model is too different. hypequery is the schema-driven, type-safe query layer that fills that gap, built specifically for ClickHouse analytics workloads.',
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
      faq={[
        {
          question: 'Is there an ORM for ClickHouse in Node.js?',
          answer:
            'Not a full ORM: ClickHouse is an analytics database without transactions or row-level updates in the usual sense, so ORM features like relations and unit-of-work tracking do not fit. Prisma, Drizzle and TypeORM do not support ClickHouse. Node.js and TypeScript teams use the official @clickhouse/client with SQL, or a query builder made for ClickHouse such as hypequery, which generates types from the live schema and runs on top of @clickhouse/client.',
        },
        {
          question: 'Does Kysely support ClickHouse?',
          answer:
            'Kysely has no official ClickHouse dialect. The community dialect @founderpath/kysely-clickhouse, listed in the Kysely docs, handles the connection, but you write the Database interface by hand and ClickHouse runtime types such as UInt64 (returned as a string) and DateTime are left to you. hypequery generates those types from the live ClickHouse schema.',
        },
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
