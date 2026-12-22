import type { Metadata } from 'next';
import { ClickhousePillarPage } from '@/components/clickhouse-pillar-page';
import { absoluteUrl, ogImage } from '@/lib/site';

// Targets "postgres mcp" / "postgres mcp server" (about 1,000 and 480 US searches a
// month, DataForSEO, checked 2026-12-18). The other Postgres MCP servers hand the
// agent a SQL tool; this page is for teams that want the agent on named measures,
// scoped to one tenant, through @hypequery/postgres.
const PATH = '/postgres-mcp';
const TITLE = 'Postgres MCP Server: Read-Only, Governed, Multi-Tenant';
const DESCRIPTION =
  'A read-only Postgres MCP server for Claude, Cursor and Codex that serves named metrics instead of SQL, with a statement timeout and one tenant per server.';

export const metadata: Metadata = {
  title: { absolute: TITLE },
  description: DESCRIPTION,
  alternates: {
    canonical: absoluteUrl(PATH),
  },
  openGraph: {
    images: ogImage('A governed Postgres MCP server'),
    type: 'website',
    url: absoluteUrl(PATH),
    title: TITLE,
    description:
      'Give Claude, Cursor and Codex named Postgres datasets and metrics as MCP tools, never raw SQL, in a read-only transaction.',
  },
  twitter: {
    card: 'summary_large_image',
    title: TITLE,
    description: 'Give AI agents approved Postgres metrics instead of a SQL tool.',
  },
};

const quickstartMcp = `// analytics/mcp.mts
import pg from 'pg';
import { createDatasetClient, dataset, dimension, measure } from '@hypequery/datasets';
import { createPostgresQueryBuilder } from '@hypequery/postgres';
import { createMCPServer } from '@hypequery/mcp';

const queryBuilder = createPostgresQueryBuilder({
  pool: new pg.Pool({ connectionString: process.env.DATABASE_URL }),
  statementTimeoutMs: 10_000, // every query runs READ ONLY, and stops after 10s
});

const Orders = dataset('orders', {
  source: 'orders',
  description: 'One row per order.',
  tenantKey: 'tenant_id',
  timeKey: 'created_at',
  dimensions: {
    status: dimension.string({ label: 'Status', description: 'completed, refunded or pending' }),
    country: dimension.string({ label: 'Country' }),
  },
  measures: {
    revenue: measure.sum('amount', { label: 'Revenue' }),
    orders: measure.count('id', { label: 'Orders' }),
  },
});

await createMCPServer({
  datasets: { orders: Orders },
  analytics: createDatasetClient({ queryBuilder }),
  // The tenant comes from how the server is started, never from the model
  tenantId: process.env.TENANT_ID,
  name: 'postgres-analytics',
});`;

const datasetCode = `import { dataset, dimension, eq, measure } from '@hypequery/datasets';

export const Subscriptions = dataset('subscriptions', {
  source: 'subscriptions',
  tenantKey: 'account_id',
  timeKey: 'started_at',
  dimensions: {
    plan: dimension.string({ description: 'free, team or enterprise' }),
    status: dimension.string({ description: 'active, trialing or canceled' }),
  },
  measures: {
    mrr: measure.sum('monthly_amount', {
      description: 'Monthly recurring revenue, active subscriptions only',
      filters: [eq('status', 'active')],
    }),
    subscriptions: measure.count('id'),
  },
});`;

const safetyCode = `const queryBuilder = createPostgresQueryBuilder({
  // Point it at a replica and a read-only role if you can
  pool: new pg.Pool({ connectionString: process.env.ANALYTICS_DATABASE_URL }),
  statementTimeoutMs: 10_000,     // default 30s; protects OLTP primaries
  searchPath: ['analytics'],      // pin search_path to the schema you expose
});

// What every MCP query runs inside:
//   BEGIN READ ONLY
//   SET LOCAL statement_timeout = 10000
//   SET LOCAL TimeZone = 'UTC'
//   <one parameterised SELECT, built from the dataset>
//   COMMIT`;

export default function PostgresMcpPage() {
  return (
    <ClickhousePillarPage
      leadPage={PATH}
      hideSetupCommand
      eyebrow="Postgres MCP"
      title="A read-only Postgres MCP server that serves metrics, not SQL"
      description="Most Postgres MCP servers give the agent a SQL tool and a connection string. This one gives Claude, Cursor or Codex the revenue, usage and churn measures you defined, bound to one tenant, inside a read-only transaction with a statement timeout."
      primaryCta={{ href: '#quickstart', label: 'Run it in five minutes' }}
      secondaryCta={{ href: '#compare', label: 'Compare Postgres MCP servers' }}
      quickstart={{
        eyebrow: 'Quickstart',
        title: 'Run a Postgres MCP server in five minutes',
        description:
          'This local example uses an orders table with id, tenant_id, status, country, amount and created_at. Replace acme with a tenant ID from your table, and DATABASE_URL with a read-only role if you have one.',
        steps: [
          {
            title: 'Install the packages',
            description: 'In your project folder. You need Node.js 20 or newer. pg is a peer: bring your own pool.',
            code: `npm install @hypequery/postgres @hypequery/datasets @hypequery/mcp pg
npm install -D tsx`,
            filename: 'terminal',
            language: 'bash',
          },
          {
            title: 'Define what the agent may query',
            description:
              'Save this as analytics/mcp.mts (the .mts extension makes it an ES module, so top-level await works in any project), with DATABASE_URL in .env. The dataset names the table, the columns an agent can group and filter by, and the measures it can ask for.',
            code: quickstartMcp,
            filename: 'analytics/mcp.mts',
          },
          {
            title: 'Connect your agent',
            description: 'Claude Code shown here; run it from your project folder.',
            code: `claude mcp add postgres-analytics -- sh -c "cd '$PWD' && TENANT_ID=acme npx tsx --env-file=.env analytics/mcp.mts"
claude mcp list`,
            filename: 'terminal',
            language: 'bash',
            alternative: {
              description:
                'Using Claude Desktop? Open Settings → Developer → Edit Config, add this entry with your project\'s absolute path, then fully quit and reopen Claude so it starts the server.',
              code: `{
  "mcpServers": {
    "postgres-analytics": {
      "command": "sh",
      "args": ["-c", "cd /absolute/path/to/your-project && TENANT_ID=acme npx tsx --env-file=.env analytics/mcp.mts"]
    }
  }
}`,
              filename: 'claude_desktop_config.json',
              language: 'json',
            },
          },
          {
            title: 'Ask a question',
            description:
              'Compare the answer with your own SQL for acme. Then start the server with a second tenant and ask again to check the scope.',
            code: `What was revenue by country for completed orders last month?`,
            filename: 'prompt',
            language: 'text',
          },
        ],
        footnote:
          'Already serving datasets over HTTP with @hypequery/serve? Pass the Postgres query builder to serve() and `npx hypequery mcp` serves the same datasets, over stdio or with --http.',
      }}
      stats={[
        { label: 'Agent surface', value: 'Named measures' },
        { label: 'Every query', value: 'READ ONLY + timeout' },
        { label: 'Works with', value: 'Claude, Cursor, Codex' },
      ]}
      comparisonMatrix={{
        eyebrow: 'Compare',
        title: 'Postgres MCP servers compared',
        description:
          'The main options as of December 2026. Each is a good fit for something; the question is whether the agent should write SQL.',
        columns: [
          { label: 'Postgres MCP Pro (crystaldba)' },
          { label: 'Microsoft postgres-mcp' },
          { label: 'Reference server (Anthropic)' },
          { label: 'hypequery', highlight: true },
        ],
        rows: [
          {
            label: 'What the agent sends',
            cells: ['SQL', 'SQL', 'SQL', 'A dataset, measures, dimensions and filters'],
          },
          {
            label: 'Read-only',
            cells: [
              'In restricted mode: read-only transactions, COMMIT and ROLLBACK rejected',
              'Per profile with access_mode: ro; write tools otherwise',
              'Yes, READ ONLY transaction',
              'By default: READ ONLY transaction, one statement per query',
            ],
          },
          {
            label: 'Query time limit',
            cells: ['Execution time limit in restricted mode', 'Not documented', 'No', 'statement_timeout, 30s by default'],
          },
          {
            label: 'Tenant scope',
            cells: ['Whatever the role can read', 'Whatever the role can read', 'Whatever the role can read', 'Fixed per server; tenant datasets refuse to run without one'],
          },
          {
            label: 'Metric definitions',
            cells: ['The agent writes them', 'The agent writes them', 'The agent writes them', 'Reviewed code, shared with your API and dashboards'],
          },
          {
            label: 'Best at',
            cells: [
              'DBA work: index tuning, health checks, EXPLAIN',
              'Coding agents on Azure and other hosted Postgres, Entra sign-in',
              'Nothing new: archived May 2025',
              'Agents that answer business questions for you or your customers',
            ],
          },
          {
            label: 'Status',
            cells: ['MIT, Python', 'Preview, proprietary', 'Archived', 'Apache 2.0, TypeScript'],
          },
        ],
        footnote:
          'Checked against each project’s README on 2026-12-18. Supabase and Neon also run MCP servers for their own platforms, aimed at managing projects and running SQL.',
      }}
      problems={[
        {
          title: 'A SQL tool is a superuser with a chat box',
          copy:
            'Read-only stops writes, not reads. An agent with SQL can read every table and column its role can, join them however it likes, and pull as many rows as it asks for.',
        },
        {
          title: 'Every agent invents its own revenue',
          copy:
            'Ask two agents for MRR and you get two queries: one counts trials, one doesn’t. Neither matches the dashboard your finance team reads.',
        },
        {
          title: 'Analytics queries land on your app’s database',
          copy:
            'Postgres serves your app too. One unbounded GROUP BY over a year of events can slow checkout for everyone, so every agent query needs a ceiling.',
        },
      ]}
      solutionSection={{
        eyebrow: 'One governed contract',
        title: 'Publish the measures your product already trusts',
        description:
          'Define dimensions, measures, relationships and the tenant column once in TypeScript. The MCP server turns that catalog into four tools: list_datasets, get_dataset_schema, query_metric and query_dataset.',
        bullets: [
          'Agents see only the datasets you register, with the descriptions you write',
          'Fields, filters, ordering and limits are validated before any SQL is built',
          'The same definitions serve your API, React hooks and the MCP server',
          'Generated SQL is hidden from the model by default, and credentials never reach it',
          'Datasets with a tenant column fail closed when the server has no tenant',
        ],
        codePanel: {
          eyebrow: 'Semantic contract',
          title: 'Define what the agent is allowed to understand',
          description:
            'Ordinary code you review, test and version with the app. The description is what the agent reads when it picks a measure, so “MRR” means one thing everywhere.',
          code: datasetCode,
        },
      }}
      implementationSection={{
        eyebrow: 'Safety',
        title: 'What each query is allowed to do on Postgres',
        description:
          '@hypequery/postgres builds one parameterised SELECT per request and runs it with guard rails meant for a database that also serves your app.',
        paragraphs: [
          'By default every query runs in its own READ ONLY transaction (readOnly: false is the only way out) with statement_timeout, a UTC session time zone and standard_conforming_strings pinned. Statements go over the extended protocol, which rejects more than one statement. On a direct or session-mode connection, cancelling a request cancels the query on the server; behind a transaction-mode pooler (such as Supabase’s port 6543 or PgBouncer in transaction mode) it runs on until statement_timeout.',
          'Point the pool at a read replica and a role that can only SELECT the tables you expose, and the agent has three layers between it and your data: the dataset catalog, the read-only transaction, and the role.',
        ],
        codePanel: {
          eyebrow: '@hypequery/postgres',
          title: 'Guard rails you set once',
          description: 'pg is not a dependency: pass any node-postgres Pool, or implement the one-method PostgresDriver interface over another client.',
          code: safetyCode,
          filename: 'analytics/db.ts',
        },
      }}
      additionalSections={[
        {
          eyebrow: 'Multi-tenant',
          title: 'One customer per server, chosen by your code',
          description:
            'For a SaaS product, the agent must answer for one customer at a time. Over stdio the server runs as the tenant you start it with. Over HTTP, each caller’s tenant comes from their verified credential.',
          paragraphs: [
            'The model never chooses the tenant and cannot widen it with a filter. If a dataset has a tenantKey and the server has no tenant, the query is refused instead of returning every customer’s rows.',
            'If you also use Postgres row-level security, keep it: it is a second check inside the database. A policy that reads a session setting such as app.tenant_id is not enough on its own for an agent that writes SQL, because any role can change its own settings. With named measures the agent never gets that chance.',
          ],
        },
        {
          eyebrow: 'Later',
          title: 'Start on Postgres, move the heavy tables later',
          description:
            'The same datasets run on ClickHouse. When an events table outgrows Postgres, copy it across and swap the query builder; the MCP tools, your API and the agent’s prompts stay the same.',
          paragraphs: [
            'Every case in the datasets test corpus runs on both engines over the same rows and must return the same results, including time zones, percentiles and running totals. ClickHouse-only features such as FINAL and aggregate-state merges are the exception.',
          ],
        },
      ]}
      chooseAlternative={{
        title: 'When another Postgres MCP server is the better choice',
        bullets: [
          'You want an agent to tune indexes, read EXPLAIN plans or check database health: use Postgres MCP Pro.',
          'Your developers want a coding agent to explore schemas and write migrations: use a SQL server in its unrestricted or read-write mode, on a development database.',
          'You manage Supabase or Neon projects from your editor: use their own MCP servers.',
          'You need ad-hoc questions nobody has modelled yet: a SQL tool answers them; named measures only answer what you defined.',
        ],
      }}
      searchIntentCards={[
        {
          title: 'Is there an official Postgres MCP server?',
          copy:
            'Not from the PostgreSQL project. Anthropic’s reference Postgres server, with a single read-only query tool, was archived in May 2025. Microsoft ships postgres-mcp in preview, and Supabase and Neon run servers for their own platforms. Postgres MCP Pro from Crystal DBA is the most used open-source option.',
        },
        {
          title: 'Is a Postgres MCP server safe on production?',
          copy:
            'Only with limits. Run it in a read-only transaction, with a statement timeout, through a role that can read only what the agent needs, ideally on a replica. Named measures go further: the agent cannot choose tables, columns or joins at all.',
        },
        {
          title: 'How do I add a Postgres MCP server to Claude Code or Cursor?',
          copy:
            'Register the command that starts it: `claude mcp add <name> -- <command>` for Claude Code, or an entry in .cursor/mcp.json for Cursor. Change into your project folder first so the server finds its .env.',
        },
        {
          title: 'Can an AI agent query Postgres for my customers?',
          copy:
            'Yes, if each server or request is bound to one customer by your code and the agent can only call approved measures. Do not rely on the prompt to keep it to one tenant.',
        },
      ]}
      sources={[
        { href: 'https://github.com/crystaldba/postgres-mcp', label: 'Postgres MCP Pro README (Crystal DBA, checked 2026-12-18)' },
        { href: 'https://github.com/microsoft/postgres-mcp', label: 'Microsoft postgres-mcp README (checked 2026-12-18)' },
        {
          href: 'https://github.com/modelcontextprotocol/servers-archived/tree/main/src/postgres',
          label: 'Archived reference Postgres MCP server (checked 2026-12-18)',
        },
        { href: 'https://www.postgresql.org/docs/current/runtime-config-client.html', label: 'PostgreSQL docs: statement_timeout and client settings' },
      ]}
      readingLinks={[
        {
          href: '/postgres-analytics',
          title: 'Postgres analytics: what to try, in order',
          description: 'Indexes, rollups, replicas and extensions, and where each stops helping.',
        },
        {
          href: '/postgres-row-level-security',
          title: 'Postgres row-level security for multi-tenant apps',
          description: 'Scope every query to one customer, behind a pool, in views and rollups, and for AI agents.',
        },
        {
          href: '/docs/mcp/programmatic',
          title: 'Start the MCP server from your own code',
          description: 'createMCPServer, tenant-scoped servers, shutdown and the config shape.',
        },
        {
          href: '/docs/mcp/clients',
          title: 'MCP client setup',
          description: 'Claude Code, Claude Desktop, Cursor and Codex entries, and Windows paths.',
        },
        {
          href: '/docs/mcp/tools',
          title: 'MCP tool catalog',
          description: 'Exactly what agents can discover and run.',
        },
        {
          href: '/docs/mcp/safety',
          title: 'MCP safety model',
          description: 'Credentials, SQL visibility, limits and tenant isolation.',
        },
        {
          href: '/clickhouse-mcp',
          title: 'Governed ClickHouse MCP server',
          description: 'The same tools on ClickHouse, for when your analytics tables move.',
        },
      ]}
      relatedPillars={[
        { href: '/postgres-analytics', label: 'Postgres analytics' },
        { href: '/postgres-row-level-security', label: 'Postgres row-level security' },
        { href: '/semantic-layer', label: 'Semantic layer' },
        { href: '/semantic-layer/analytics-mcp-server', label: 'Analytics MCP server' },
        { href: '/semantic-layer/ai-agents', label: 'AI semantic layer' },
        { href: '/clickhouse-mcp', label: 'ClickHouse MCP' },
      ]}
      nextStep={{
        eyebrow: 'Next step',
        title: 'Give one Postgres table to your first agent',
        description:
          'Install @hypequery/postgres and @hypequery/mcp, define one dataset, and connect it to Claude Code or Cursor.',
        primaryCta: { href: '#quickstart', label: 'Back to the quickstart' },
        secondaryCta: { href: '/docs/mcp/safety', label: 'Review safety' },
      }}
    />
  );
}
