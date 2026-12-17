import { marketing } from '@/components/ui/marketing';
import { FeatureCard } from './FeatureCard';

const features = [
  {
    title: 'Type safety',
    description: 'Catch invalid queries in your editor and get typed results directly from your ClickHouse schema.',
    href: '/docs/query-building/basics',
    art: (
      <>
        <path d="M17 7H8V41H17M47 7H56V41H47" strokeWidth="2.5" />
        <path d="M20 24 29 33 45 15" strokeWidth="4" />
      </>
    ),
  },
  {
    title: 'Multi-tenancy',
    description: 'Automatically scope queries to the signed-in customer.',
    href: '/docs/datasets/multi-tenancy',
    art: (
      <>
        <path d="M3 10H12Q18 10 18 16V34Q18 40 24 40H32M61 40H52Q46 40 46 34V16Q46 10 40 10H32" />
        <rect x="22" y="21" width="20" height="16" rx="3" fill="currentColor" />
        <path d="M26 21V17A6 6 0 0 1 38 17V21" strokeWidth="2.5" />
        <path d="M32 27V31" stroke="var(--bg)" strokeWidth="2.5" />
      </>
    ),
  },
  {
    title: 'Metrics as code',
    description: 'Define calculations, ratios and period comparisons once. Reuse them everywhere.',
    href: '/docs/datasets/measures',
    art: (
      <>
        <path d="M6 42H60M11 33V42M23 27V42M35 31V42M47 20V42M59 13V42" strokeWidth="4" opacity=".3" />
        <path d="M5 24 20 13 34 19 57 4M48 4H57V13" strokeWidth="2.5" />
      </>
    ),
  },
  {
    title: 'Automatic joins',
    description: 'Declare relationships between datasets and let hypequery generate the SQL.',
    href: '/docs/datasets/relationships',
    art: (
      <>
        <circle cx="23" cy="25" r="18" />
        <circle cx="41" cy="25" r="18" />
        <path d="M32 9.41A18 18 0 0 1 32 40.59A18 18 0 0 1 32 9.41Z" fill="currentColor" />
      </>
    ),
  },
  {
    title: 'Query guardrails',
    description: 'Control which fields, filters and operators callers can use. Enforce result limits.',
    href: '/docs/datasets/serve-integration',
    art: (
      <>
        <rect x="7" y="6" width="49" height="36" rx="5" />
        <path d="M7 17H56M7 29H56M22 6V42M41 6V42" opacity=".4" />
        <rect x="22" y="6" width="19" height="36" rx="2" fill="currentColor" />
        <path d="M27 24 30 27 36 20" stroke="var(--bg)" strokeWidth="2" />
      </>
    ),
  },
  {
    title: 'Built-in caching',
    description: 'Serve repeated queries from cache, with separate entries for each tenant.',
    href: '/docs/datasets/caching',
    art: (
      <>
        <path d="M5 32 32 44 59 32M5 24 32 36 59 24" />
        <path d="M5 16 32 4 59 16 32 28Z" fill="var(--accent-soft)" />
        <path d="M20 16 32 11 44 16 32 21Z" fill="currentColor" />
      </>
    ),
  },
];

export function FeatureGrid() {
  return (
    <section aria-labelledby="feature-grid-title" className={`${marketing.container} ${marketing.homeSectionSpacing}`}>
      <h2 id="feature-grid-title" className="home-section-title text-text">What hypequery handles for you</h2>
      <div className="mt-8 grid gap-x-10 sm:grid-cols-2 lg:grid-cols-3 lg:gap-x-14">
        {features.map(feature => <FeatureCard key={feature.href} {...feature} />)}
      </div>
    </section>
  );
}
