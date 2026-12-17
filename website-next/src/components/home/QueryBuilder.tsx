import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import { marketing } from '../ui/marketing';
import { StaticCode } from './StaticCode';
import { InstallCommand } from './InstallCommand';

const query = `const revenue = await db
  .table('orders')
  .select(['country'])
  .where('tenant_id', 'eq', tenantId)
  .sum('amount', 'revenue')
  .groupBy('country')
  .orderBy('revenue', 'DESC')
  .execute();`;

const sql = `SELECT
  country,
  sum(amount) AS revenue
FROM orders
WHERE tenant_id = {tenantId:String}
GROUP BY country
ORDER BY revenue DESC`;

export function QueryBuilder() {
  return (
    <section id="query-builder" aria-labelledby="builder-title" className={`mx-auto max-w-[1280px] scroll-mt-28 px-5 sm:px-8 ${marketing.homeSectionSpacing}`}>
      <div className="grid items-center gap-8 md:grid-cols-[1fr_1.2fr] lg:gap-16">
        <div>
          <h2 className="home-section-title text-balance" id="builder-title">Start with the query builder</h2>
          <p className="mt-4 max-w-md leading-7 text-text-muted">
            Generate types from your ClickHouse schema and start with type-safe queries. Reach for more only if you need it.
          </p>
          <InstallCommand className="mt-6 max-w-full" command="npm install @hypequery/clickhouse" location="homepage_builder" />
          <Link className="mt-5 flex w-fit items-center gap-2 text-sm font-medium text-accent hover:underline" href="/docs/query-building/basics">
            Read the query builder docs <ArrowRight size={15} />
          </Link>
        </div>
        <div className="min-w-0 rounded-2xl bg-accent-soft p-3 lg:p-6" style={{ backgroundImage: 'radial-gradient(var(--border-strong) 0.75px, transparent 0.9px)', backgroundSize: '13px 13px' }}>
          <div className="overflow-hidden rounded-xl border border-border-strong bg-bg-card shadow-card">
            <fieldset className="group flex min-w-0 flex-wrap items-center" aria-label="Revenue query language">
              {['TypeScript', 'SQL'].map((lang, i) => (
                <label key={lang} className="cursor-pointer border-b-2 border-transparent px-5 py-3 text-sm text-text-muted has-checked:border-accent has-checked:text-accent has-focus-visible:outline-2">
                  <input className="sr-only" type="radio" name="query-language" value={lang} defaultChecked={!i} />{lang}
                </label>
              ))}
              <div className="min-h-[184px] sm:min-h-[226px] w-full min-w-0 border-t border-border p-4 sm:p-6 group-has-[input[value=SQL]:checked]:hidden">
                <StaticCode code={query} className="text-[11px]! sm:text-[13px]!" />
              </div>
              <div className="hidden min-h-[184px] sm:min-h-[226px] w-full min-w-0 border-t border-border p-4 sm:p-6 group-has-[input[value=SQL]:checked]:block">
                <StaticCode code={sql} lang="sql" className="text-[11px]! sm:text-[13px]!" />
              </div>
            </fieldset>
          </div>
        </div>
      </div>
    </section>
  );
}
