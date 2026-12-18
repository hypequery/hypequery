import type { Metadata } from 'next';
import Link from 'next/link';
import CodeWindow from '@/components/CodeWindow';
import { HubFaq, HubLinkGrid, HubSection, HubShell, HubSources, HubTable, type HubLink } from '@/components/hub-page';
import { marketing } from '@/components/ui/marketing';
import { absoluteUrl, ogImage } from '@/lib/site';
import { faqJsonLd, techArticleJsonLd, type FaqItem } from '@/lib/structured-data';
import { updatedFor } from '@/data/page-dates';

// Guide to Postgres row-level security for multi-tenant apps, written for the
// case the RLS tutorials skip: dashboards, APIs and AI agents running the
// queries. hypequery datasets run on Postgres through @hypequery/postgres, so
// the API-layer section points at it; merge only once that package is on npm.
const PATH = '/postgres-row-level-security';
const TITLE = 'Postgres Row-Level Security for Multi-Tenant Apps and AI';
const DESCRIPTION =
  'How Postgres row-level security works, setting the tenant safely behind a connection pool, where RLS leaks or gets slow, and scoping dashboards and AI agents.';
const PUBLISHED = '2026-12-17';
const UPDATED = updatedFor(PATH);
// Every behaviour on this page was checked against postgresql.org/docs/current
// (PostgreSQL 19) and run on PostgreSQL 17.12 on this date: owner bypass and
// FORCE, SET LOCAL vs SET, superuser-owned views, security_invoker, materialized
// views, the missing-setting policy and index use.
const VERIFIED_ON = 'December 17, 2026';

export const metadata: Metadata = {
  title: { absolute: TITLE },
  description: DESCRIPTION,
  alternates: { canonical: absoluteUrl(PATH) },
  openGraph: {
    type: 'article',
    url: absoluteUrl(PATH),
    title: TITLE,
    description: DESCRIPTION,
    images: ogImage('Postgres row-level security'),
  },
  twitter: {
    card: 'summary_large_image',
    title: TITLE,
    description: DESCRIPTION,
  },
};

const inlineLink =
  'font-medium text-text underline decoration-border-strong underline-offset-4 transition hover:text-accent hover:decoration-accent';
const inlineCode = 'font-mono text-[0.92em] text-text';

const policySql = `ALTER TABLE events ENABLE ROW LEVEL SECURITY;
-- Without FORCE, the table's owner skips every policy
ALTER TABLE events FORCE ROW LEVEL SECURITY;

-- The app connects as a role that owns nothing and can't bypass RLS
CREATE ROLE app_reader LOGIN NOBYPASSRLS;
GRANT SELECT ON events TO app_reader;

-- TO scopes the policy to that role. Without it the policy applies
-- to every role, and policies for the same role are ORed together.
CREATE POLICY tenant_isolation ON events
  TO app_reader
  USING (
    tenant_id = nullif(current_setting('app.tenant_id', true), '')::int
  );`;

const requestSql = `BEGIN;
SET LOCAL app.tenant_id = '42';   -- cleared at COMMIT or ROLLBACK

SELECT date_trunc('day', occurred_at) AS day, count(*)
FROM events
WHERE occurred_at >= now() - interval '30 days'
GROUP BY 1;                        -- tenant 42's rows only

COMMIT;`;

const nodeTs = `// node-postgres: the tenant is set inside the same transaction
// as the query, so a pooled connection never keeps it.
export async function forTenant<T>(tenantId: string, run: (c: PoolClient) => Promise<T>) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
    const result = await run(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}`;

const viewSql = `-- Checks events as the person querying, not the view's owner
CREATE VIEW tenant_events WITH (security_invoker = true) AS
SELECT tenant_id, occurred_at, event_type
FROM events;`;

const bypassRows = [
  ['Superusers', 'Always skip RLS', 'Never connect the app or an agent as a superuser'],
  ['Roles with BYPASSRLS', 'Always skip RLS', 'Check with SELECT rolname FROM pg_roles WHERE rolbypassrls'],
  ['The table owner', 'Skips RLS unless the table has FORCE ROW LEVEL SECURITY', 'Use FORCE, and connect as a role that owns nothing'],
  [
    'Views (default)',
    'Read the table as the view’s owner, with the owner’s policies',
    'Create views WITH (security_invoker = true), Postgres 15 and later',
  ],
  [
    'Materialized views',
    'Store rows computed at refresh, as the owner. RLS can’t be enabled on them',
    'Keep tenant_id in it, and grant access only through a security_barrier view that filters on the tenant',
  ],
  ['Foreign keys and unique checks', 'Always skip RLS, so a failed insert can reveal that a row exists', 'Don’t let tenants choose ids that collide across tenants'],
];

const layerRows = [
  ['Where the check runs', 'In Postgres, on every query', 'In your API, before SQL is built'],
  ['Covers', 'Every client: app, psql, BI tools, an agent with SQL', 'Only queries that go through the API'],
  ['Misses', 'Superusers, owners without FORCE, default views, materialized views', 'Anything that connects to Postgres directly'],
  ['When the tenant is missing', 'Depends on the policy: an error, or no rows', 'The API refuses the request'],
  ['What an agent can ask for', 'Any SQL the role allows', 'Only the measures and dimensions you define'],
  ['Moves to ClickHouse with the data', 'No: ClickHouse has its own row policies', 'Yes, if the API layer supports both'],
];

const faqItems: FaqItem[] = [
  {
    question: 'Does row-level security slow down Postgres queries?',
    answer:
      'A simple policy that compares an indexed tenant_id column with a setting adds little. Postgres adds the policy condition to the query, and an index that starts with tenant_id can satisfy it. Policies that call functions, join other tables or use subqueries cost more because they run as part of every query. Check with EXPLAIN that the plan uses your tenant index.',
  },
  {
    question: 'What happens if the tenant setting is missing?',
    answer:
      'With current_setting(\'app.tenant_id\') and no setting, the query fails with "unrecognized configuration parameter". With current_setting(\'app.tenant_id\', true) wrapped in nullif, the policy compares against NULL and returns no rows. Either fails closed. Pick the error if you want missing tenants to show up in logs.',
  },
  {
    question: 'Does RLS work with PgBouncer?',
    answer:
      'Yes, if the tenant is set inside each transaction with SET LOCAL or set_config(..., true). In transaction pooling mode PgBouncer does not support session SET, so a plain SET can stay on a server connection that the next client then uses.',
  },
  {
    question: 'Does Supabase use row-level security?',
    answer:
      'Yes. Supabase exposes tables to the browser through its API and relies on Postgres RLS policies, usually based on auth.uid(), to decide which rows each user sees. The rules on this page about owners, views and materialized views apply there too.',
  },
  {
    question: 'Is RLS better than a schema or database per tenant?',
    answer:
      'RLS keeps every tenant in one set of tables, so migrations and cross-tenant reporting stay simple, and isolation depends on the policies being right. A schema or database per tenant isolates more strongly but multiplies migrations and connections. One set of tables suits many small tenants; separate databases suit a few large ones with strict contracts.',
  },
  {
    question: 'Do RLS policies apply on read replicas?',
    answer:
      'On a streaming (physical) replica, yes: policies are part of the schema, so the replica has them and filters queries the same way. SET LOCAL works on a hot standby because it changes only the session. Logical replication copies rows, not policies, so a logical subscriber needs its own policies.',
  },
  {
    question: 'Can row-level security stop an AI agent reading another tenant’s data?',
    answer:
      'Only if the agent connects as a role that can’t bypass RLS, the policy uses something the agent can’t change, and every object it can read is covered. A setting such as app.tenant_id is not enough, because any role can call set_config, and default views and materialized views are not covered. A login role per tenant, with a policy on current_user and the setting-based policy scoped to the app’s role, works. Giving the agent named measures through an API removes SQL from the agent entirely.',
  },
];

const nextLinks: HubLink[] = [
  {
    href: '/postgres-mcp',
    title: 'A read-only Postgres MCP server',
    description: 'Agents query named measures, scoped to one tenant, instead of writing SQL.',
  },
  {
    href: '/postgres-analytics',
    title: 'Postgres analytics getting slow?',
    description: 'Indexes, rollups, replicas and extensions in the order to try them, before a second database.',
  },
  {
    href: '/clickhouse-multi-tenant-analytics',
    title: 'Multi-tenant analytics on ClickHouse',
    description: 'Tenant isolation for analytics once the event tables move to ClickHouse.',
  },
  {
    href: '/postgres-to-clickhouse',
    title: 'Postgres to ClickHouse: every replication option',
    description: 'ClickPipes, PeerDB, Debezium and managed CDC compared.',
  },
  {
    href: '/docs/mcp/safety',
    title: 'MCP safety: tenant scope for AI agents',
    description: 'How the hypequery MCP server fixes the tenant per session and exposes no raw SQL.',
  },
  {
    href: '/embedded-analytics',
    title: 'Embedded analytics',
    description: 'Showing each customer their own dashboards, and what has to be true to do it safely.',
  },
  {
    href: '/saas-analytics-backend',
    title: 'Build a SaaS analytics backend in TypeScript',
    description: 'Postgres for the app, ClickHouse for analytics, and a typed API between them.',
  },
];

const sources = [
  {
    vendor: 'PostgreSQL docs',
    urls: [
      'https://www.postgresql.org/docs/current/ddl-rowsecurity.html',
      'https://www.postgresql.org/docs/current/sql-createpolicy.html',
      'https://www.postgresql.org/docs/current/sql-altertable.html',
      'https://www.postgresql.org/docs/current/sql-createview.html',
      'https://www.postgresql.org/docs/current/functions-admin.html',
      'https://www.postgresql.org/docs/15/release-15.html',
    ],
  },
  {
    vendor: 'Connection pooling',
    urls: ['https://www.pgbouncer.org/features.html'],
  },
];

export default function PostgresRowLevelSecurityPage() {
  return (
    <HubShell
      path={PATH}
      breadcrumbs={[
        { label: 'Home', href: '/' },
        { label: 'Postgres analytics', href: '/postgres-analytics' },
        { label: 'Row-level security' },
      ]}
      eyebrow="Postgres row-level security"
      title="Postgres row-level security, for dashboards and AI agents"
      updated={UPDATED}
      lead={
        <p>
          Row-level security lets Postgres decide which rows each tenant can see, so a missing{' '}
          <code className={inlineCode}>WHERE tenant_id = …</code> in one query doesn’t leak another customer’s data.
          This guide sets it up for a multi-tenant app, then covers the cases most tutorials skip: connection pools,
          views, rollups, and dashboards or AI agents running the queries.
        </p>
      }
      primaryCta={{ href: '#setup', label: 'Set up RLS', target: 'pg_rls_setup' }}
      secondaryCta={{ href: '#bypass', label: 'What skips RLS', target: 'pg_rls_bypass' }}
      definition={{
        term: 'What is row-level security in Postgres?',
        body: (
          <p>
            Row-level security (RLS) adds a policy to a table: a condition Postgres attaches to every query on it. Once
            a table has RLS enabled, a query only sees the rows its policy allows, and with no policy at all it sees
            none. In a multi-tenant app the policy usually compares a <code className={inlineCode}>tenant_id</code>{' '}
            column with the tenant of the current request.
          </p>
        ),
      }}
      jsonLd={[
        techArticleJsonLd({ path: PATH, headline: TITLE, description: DESCRIPTION, datePublished: PUBLISHED, dateModified: UPDATED }),
        faqJsonLd(faqItems),
      ]}
    >
      <HubSection
        id="setup"
        eyebrow="Setup"
        title="A tenant policy in four statements"
        intro={
          <p>
            Enable RLS, force it for the owner too, add one policy that reads the tenant from a setting, and connect the
            app as a role that owns nothing.
          </p>
        }
      >
        <CodeWindow code={policySql} filename="rls.sql" language="sql" />
        <div className="mt-8 max-w-[760px] space-y-4 text-body text-text-muted">
          <p>
            <code className={inlineCode}>{"current_setting('app.tenant_id', true)"}</code> returns nothing instead of
            failing when the setting is missing, and <code className={inlineCode}>nullif</code> turns that into NULL. A
            comparison with NULL is never true, so a request that forgot to set a tenant gets no rows. Drop the{' '}
            <code className={inlineCode}>true</code> if you’d rather it fail with an error you can see in logs.
          </p>
          <p>
            A setting name needs a dot, such as <code className={inlineCode}>app.tenant_id</code>. Postgres treats
            dotted names as custom settings, so no configuration change is needed.
          </p>
        </div>
      </HubSection>

      <HubSection
        band
        eyebrow="Per request"
        title="Set the tenant inside the transaction"
        intro={
          <>
            <p>
              Set the tenant with <code className={inlineCode}>SET LOCAL</code>, or{' '}
              <code className={inlineCode}>set_config(…, true)</code> from a driver, inside the transaction that runs the
              query. Postgres clears it at commit or rollback.
            </p>
            <p>
              A plain <code className={inlineCode}>SET</code> lasts for the whole connection. With a pool, that
              connection goes back to the pool still set to the last tenant. PgBouncer in transaction mode lists session{' '}
              <code className={inlineCode}>SET</code> as unsupported for exactly this reason.
            </p>
          </>
        }
      >
        <CodeWindow code={requestSql} filename="request.sql" language="sql" />
        <div className="mt-6">
          <CodeWindow code={nodeTs} filename="for-tenant.ts" language="typescript" />
        </div>
        <div className="mt-6 max-w-[760px] space-y-4 text-body text-text-muted">
          <p>
            The tenant must come from your auth, such as the signed-in user’s organisation. Never take it from a query
            parameter or a request body.
          </p>
        </div>
      </HubSection>

      <HubSection
        id="bypass"
        eyebrow="Gaps"
        title="What skips row-level security"
        intro={
          <p>
            Most RLS leaks come from something that never runs the policy. We ran each of these on Postgres 17. A view
            created by a superuser returned all six rows of a two-tenant table to a role scoped to one tenant, and a
            materialized view returned both tenants’ totals.
          </p>
        }
      >
        <HubTable
          caption="Postgres roles and objects that bypass row-level security, and the fix for each"
          columns={['Who or what', 'Behaviour', 'Fix']}
          rows={bypassRows}
        />
        <div className="mt-8">
          <CodeWindow code={viewSql} filename="tenant_events.sql" language="sql" />
        </div>
      </HubSection>

      <HubSection
        band
        eyebrow="Analytics"
        title="Row-level security on analytics queries"
        intro={
          <p>
            Customer-facing dashboards run the heaviest queries a tenant will send, so the policy has to stay cheap and
            the rollups have to stay scoped.
          </p>
        }
      >
        <div className="max-w-[760px] space-y-4 text-body text-text-muted">
          <h3 className="text-lg font-medium text-text">Keep the policy a single comparison</h3>
          <p>
            Postgres adds the policy’s condition to the query, so <code className={inlineCode}>tenant_id = …</code>{' '}
            can use an index on <code className={inlineCode}>(tenant_id, occurred_at)</code>. On 500,000 rows, EXPLAIN
            showed the policy and the date filter as a single index condition. Policies that look up a membership table
            or call a function per row run on every row the query touches.
          </p>
          <h3 className="text-lg font-medium text-text">Rollups need their own tenant filter</h3>
          <p>
            Materialized views are the usual fix for slow dashboards, and Postgres can’t apply RLS to them. Keep{' '}
            <code className={inlineCode}>tenant_id</code> in every rollup, revoke direct access, and grant the app a
            view with <code className={inlineCode}>security_barrier</code> that filters on the tenant setting. Don’t
            use <code className={inlineCode}>security_invoker</code> here: the reader would need SELECT on the
            materialized view itself, and could then skip the view. Summary tables built by a job are ordinary tables,
            so they can have their own policy.
          </p>
          <h3 className="text-lg font-medium text-text">Replicas</h3>
          <p>
            Policies are part of the schema, so a streaming (physical) replica filters the same way as the primary.
            Logical replication copies rows, not policies, so a logical subscriber needs its own.{' '}
            <code className={inlineCode}>SET LOCAL</code> works on a hot standby because it only changes the session.
            For when to move reports to a replica, see{' '}
            <Link href="/postgres-analytics" className={inlineLink}>
              slow Postgres analytics
            </Link>
            .
          </p>
        </div>
      </HubSection>

      <HubSection
        eyebrow="AI agents"
        title="Row-level security and AI agents"
        intro={
          <p>
            An agent that writes SQL can read whatever its database role can read. RLS is a good backstop for that, and
            it works only if the agent can’t reach anything the policies don’t cover.
          </p>
        }
      >
        <div className="max-w-[760px] space-y-4 text-body text-text-muted">
          <ul className="list-disc space-y-2 pl-5">
            <li>
              <strong className="font-medium text-text">Connect as a scoped role.</strong> No superuser, no{' '}
              <code className={inlineCode}>BYPASSRLS</code>, no table ownership, and SELECT only on the tables and{' '}
              <code className={inlineCode}>security_invoker</code> views it needs.
            </li>
            <li>
              <strong className="font-medium text-text">Don’t trust a setting the agent can change.</strong> Any role
              can call <code className={inlineCode}>set_config</code>, even inside a single SELECT, so a policy based on{' '}
              <code className={inlineCode}>app.tenant_id</code> only protects SQL your own code writes. For SQL an agent
              writes, connect as a login role per tenant and base the policy on{' '}
              <code className={inlineCode}>current_user</code>, which the agent can’t change. Scope the setting-based
              policy to the app’s role with <code className={inlineCode}>TO</code>: policies are combined with OR, so a
              policy that applies to every role gives the agent back whatever tenant it sets.
            </li>
            <li>
              <strong className="font-medium text-text">Add limits.</strong> A{' '}
              <code className={inlineCode}>statement_timeout</code> on the role, and a read replica, keep one
              agent’s 40-second scan from slowing the app.
            </li>
            <li>
              <strong className="font-medium text-text">Or don’t give it SQL.</strong> An agent that can only ask for
              named measures, such as revenue by month, can’t write a query that reaches another tenant. That is the
              API-layer approach below, and what a{' '}
              <Link href="/postgres-mcp" className={inlineLink}>
                governed Postgres MCP server
              </Link>{' '}
              does.
            </li>
          </ul>
        </div>
      </HubSection>

      <HubSection
        band
        eyebrow="Two layers"
        title="Row-level security in Postgres, or a tenant filter in your API?"
        intro={
          <p>
            For customer-facing analytics, use both. RLS protects every client that connects to Postgres. A tenant filter
            in the API layer decides what the tenant can ask for in the first place, and it still applies when a table
            moves to another database.
          </p>
        }
      >
        <HubTable
          caption="Postgres row-level security compared with a tenant filter in the API layer"
          columns={['', 'Row-level security in Postgres', 'Tenant filter in the API layer']}
          rows={layerRows}
        />
        <div className="mt-8 max-w-[760px] space-y-4 text-body text-text-muted">
          <p>
            hypequery is an API layer of this kind, for Postgres (through{' '}
            <code className={inlineCode}>@hypequery/postgres</code>) and ClickHouse. A dataset with a{' '}
            <code className={inlineCode}>tenantKey</code> won’t run without a tenant, every query is filtered to it, and
            dashboards, the HTTP API and the{' '}
            <Link href="/postgres-mcp" className={inlineLink}>
              MCP server for agents
            </Link>{' '}
            all go through the same definitions. On Postgres each query also runs in a{' '}
            <code className={inlineCode}>READ ONLY</code> transaction with a statement timeout, and your RLS policies
            still apply underneath as the second layer.
          </p>
          <p>
            If the event tables later move to ClickHouse, the tenant rules move with the metric definitions instead of
            being rewritten as ClickHouse row policies.
          </p>
        </div>
      </HubSection>

      <HubSection eyebrow="Questions" title="Postgres row-level security FAQ">
        <HubFaq items={faqItems} />
      </HubSection>

      <HubSection band eyebrow="Keep reading" title="Multi-tenant analytics, next steps">
        <HubLinkGrid links={nextLinks} />
      </HubSection>

      <section className={`${marketing.container} py-14`}>
        <div className="rounded-xl border border-border-strong bg-bg-card p-8 shadow-card md:flex md:items-center md:justify-between md:gap-8">
          <div>
            <p className={marketing.eyebrow}>Next step</p>
            <h2 className="mt-3 text-2xl font-normal tracking-[-0.03em] text-text">
              Define tenant-scoped metrics once
            </h2>
            <p className="mt-3 max-w-2xl text-sm leading-6 text-text-muted">
              The quick start builds a dataset with a tenant key on ClickHouse and serves it to an API, a dashboard and an
              AI agent.
            </p>
          </div>
          <div className="mt-6 flex shrink-0 flex-wrap gap-3 md:mt-0">
            <Link
              href="/docs/quick-start"
              data-umami-event="cta_click"
              data-umami-event-target="quick_start"
              data-umami-event-location="hub_next_step_primary"
              className={marketing.primaryButton}
            >
              Open the quick start <span aria-hidden="true">→</span>
            </Link>
            <Link href="/clickhouse-multi-tenant-analytics" className={marketing.secondaryButton}>
              Multi-tenant ClickHouse
            </Link>
          </div>
        </div>
      </section>

      <HubSources checkedOn={VERIFIED_ON} sources={sources} />
    </HubShell>
  );
}
