export type SeoLink = {
  label: string;
  href: string;
};

export type SeoLinkGroup = {
  title: string;
  links: SeoLink[];
};

export const seoFooterGroups: SeoLinkGroup[] = [
  {
    title: 'Product',
    links: [
      { label: 'Docs', href: '/docs' },
      { label: 'Quick Start', href: '/docs/quick-start' },
      { label: 'ClickHouse TypeScript', href: '/clickhouse-typescript' },
      { label: 'Type-Safe SQL', href: '/type-safe-sql-typescript' },
      { label: 'Query Builder', href: '/clickhouse-query-builder' },
      { label: 'Analytics', href: '/clickhouse-analytics' },
      { label: 'Semantic Layer', href: '/clickhouse-semantic-layer' },
      { label: 'Schema Types', href: '/clickhouse-schema' },
    ],
  },
  {
    title: 'Frameworks',
    links: [
      { label: 'ClickHouse JavaScript', href: '/clickhouse-js' },
      { label: 'ClickHouse Node.js', href: '/clickhouse-nodejs' },
      { label: 'ClickHouse React', href: '/clickhouse-react' },
      { label: 'ClickHouse Next.js', href: '/clickhouse-nextjs' },
      { label: 'ClickHouse REST API', href: '/clickhouse-api' },
      { label: 'OpenAPI', href: '/clickhouse-openapi' },
    ],
  },
  {
    title: 'Use Cases',
    links: [
      { label: 'ClickHouse Dashboard', href: '/clickhouse-dashboard' },
      { label: 'Postgres to ClickHouse', href: '/postgres-to-clickhouse' },
      { label: 'Product Analytics', href: '/clickhouse-product-analytics' },
      { label: 'Real-Time Analytics', href: '/clickhouse-real-time-analytics' },
      { label: 'Audit Log', href: '/clickhouse-audit-log' },
      { label: 'Time Series', href: '/clickhouse-time-series' },
      { label: 'SaaS Analytics', href: '/clickhouse-saas-analytics' },
      { label: 'Multi-Tenant Analytics', href: '/clickhouse-multi-tenant-analytics' },
      { label: 'SaaS Analytics Backend', href: '/saas-analytics-backend' },
      { label: 'Postgres Analytics', href: '/postgres-analytics' },
      { label: 'Postgres Row-Level Security', href: '/postgres-row-level-security' },
      { label: 'Postgres MCP Server', href: '/postgres-mcp' },
    ],
  },
  {
    title: 'Compare',
    links: [
      { label: 'Comparison Hub', href: '/compare' },
      { label: 'vs ClickHouse Client', href: '/compare/hypequery-vs-clickhouse-client' },
      { label: 'vs Kysely', href: '/compare/hypequery-vs-kysely' },
      { label: 'vs Drizzle', href: '/compare/hypequery-vs-drizzle' },
      { label: 'vs Prisma', href: '/compare/hypequery-vs-prisma' },
      { label: 'vs Cube', href: '/compare/hypequery-vs-cube' },
      { label: 'vs ClickHouse Agents', href: '/compare/hypequery-vs-clickhouse-agents' },
      { label: 'vs Tinybird', href: '/compare/hypequery-vs-tinybird' },
      { label: 'ClickHouse Cloud vs Tinybird', href: '/compare/clickhouse-cloud-vs-tinybird' },
      { label: 'vs Moose', href: '/compare/hypequery-vs-moose' },
      { label: 'vs dbt', href: '/compare/hypequery-vs-dbt' },
      { label: 'vs Propel', href: '/compare/hypequery-vs-propel' },
      { label: 'vs TypeORM', href: '/compare/hypequery-vs-typeorm' },
      { label: 'vs Metabase', href: '/compare/hypequery-vs-metabase' },
      { label: 'vs HTTP Interface', href: '/compare/hypequery-vs-clickhouse-http' },
      { label: 'vs Raw SQL', href: '/compare/hypequery-vs-raw-sql' },
    ],
  },
  {
    title: 'Alternatives',
    links: [
      { label: 'Cube.js Alternative', href: '/cube-js-alternative' },
      { label: 'Tinybird Alternative', href: '/tinybird-alternative' },
      { label: 'MooseStack Alternative', href: '/compare/hypequery-vs-moose' },
      { label: 'Cube vs Tinybird vs hypequery', href: '/compare/cube-vs-tinybird-vs-hypequery' },
    ],
  },
  {
    title: 'More',
    links: [
      { label: 'Use Cases', href: '/use-cases' },
      { label: 'Internal Product APIs', href: '/use-cases/internal-product-apis' },
      { label: 'Multi-Tenant SaaS', href: '/use-cases/multi-tenant-saas' },
      { label: 'ClickHouse MCP', href: '/clickhouse-mcp' },
      { label: 'ClickHouse AI chat', href: '/clickhouse-ai' },
      { label: 'ClickHouse ORM', href: '/clickhouse-orm' },
      { label: 'Does Prisma Support ClickHouse?', href: '/blog/does-prisma-support-clickhouse' },
      { label: 'Query Builder vs ORM', href: '/blog/query-builder-vs-orm-clickhouse' },
    ],
  },
  {
    title: 'Functions',
    links: [
      { label: 'Function Reference', href: '/clickhouse/functions' },
      { label: 'toStartOfDay', href: '/clickhouse/functions/to-start-of-day' },
      { label: 'toStartOfInterval', href: '/clickhouse/functions/to-start-of-interval' },
      { label: 'uniq', href: '/clickhouse/functions/uniq' },
      { label: 'quantile', href: '/clickhouse/functions/quantile' },
      { label: 'groupArray', href: '/clickhouse/functions/group-array' },
      { label: 'dateDiff', href: '/clickhouse/functions/date-diff' },
      { label: 'arrayMap', href: '/clickhouse/functions/array-map' },
      { label: 'coalesce', href: '/clickhouse/functions/coalesce' },
    ],
  },
];

export const homepageResourceLinks: SeoLink[] = [
  { label: 'ClickHouse TypeScript', href: '/clickhouse-typescript' },
  { label: 'ClickHouse Query Builder', href: '/clickhouse-query-builder' },
  { label: 'ClickHouse React', href: '/clickhouse-react' },
  { label: 'ClickHouse Next.js', href: '/clickhouse-nextjs' },
  { label: 'ClickHouse Analytics', href: '/clickhouse-analytics' },
  { label: 'ClickHouse MCP', href: '/clickhouse-mcp' },
];
