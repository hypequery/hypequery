import Link from 'next/link';
import { DataTrails } from './DataTrails';
import { InstallCommand } from './InstallCommand';
import styles from './QueryBuilder.module.css';
import { marketing } from '../ui/marketing';
import { StaticCode } from './StaticCode';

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

const examples = [
  { label: 'TypeScript', lang: 'ts', code: query },
  { label: 'SQL', lang: 'sql', code: sql },
];

export function QueryBuilder() {
  return (
    <section id="query-builder" aria-labelledby="builder-title" className={`scroll-mt-28 overflow-clip ${marketing.homeSectionSpacing}`}>
      <div className={`${marketing.container} ${styles.layout}`}>
        <div className={styles.intro}>
          <h2 className="home-section-title" id="builder-title">Start with the query builder</h2>
          <p className="mt-4 max-w-md leading-7 text-text-muted">
            Generate types from your ClickHouse schema and start with type-safe queries. Reach for more only if you need it.
          </p>
          <InstallCommand
            command="npm install @hypequery/clickhouse"
            location="home_query_builder"
            className="mt-6 max-w-full max-[370px]:text-[11px]"
          />
          <Link className="mt-5 block w-fit text-sm font-semibold text-accent hover:underline" href="/docs/query-building/basics">
            Read the query builder docs
          </Link>
        </div>
        <div className={styles.stage}>
          <DataTrails className={styles.trails} />
          <fieldset className={styles.editor} aria-label="Revenue query language">
            {examples.map(({ label, lang, code }, i) => (
              <div className={styles.example} key={lang}>
                <label>
                  <input className="sr-only" type="radio" name="query-language" value={label} defaultChecked={i === 0} />
                  {label}
                </label>
                <div className={styles.sample}>
                  <StaticCode code={code} lang={lang} className={styles.code} />
                </div>
              </div>
            ))}
          </fieldset>
        </div>
      </div>
    </section>
  );
}
