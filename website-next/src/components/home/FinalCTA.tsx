import Link from 'next/link';
import { marketing } from '../ui/marketing';
import { HypequeryMascotIcon } from '../HypequeryMascotIcon';
import { SetupCommand } from './SetupCommand';

// The section hubs for readers still comparing options. The homepage is the
// strongest page on the site, so these links also carry weight to the hubs.
const GUIDE_LINKS = [
  { href: '/compare', label: 'Compare hypequery' },
  { href: '/semantic-layer', label: 'What is a semantic layer' },
  { href: '/embedded-analytics', label: 'Embedded analytics' },
] as const;

export function FinalCTA() {
  return (
    <section className={`mx-auto max-w-[1280px] px-8 text-center ${marketing.homeSectionSpacing}`}>
      <div aria-hidden="true" className="relative mx-auto mb-5 flex h-16 items-center justify-center text-accent">
        <svg className="absolute inset-0 h-full w-full" viewBox="0 0 1000 64" preserveAspectRatio="none" fill="none">
          {[-3, -2, -1, 0, 1, 2, 3].map(i => (
            <path
              key={i}
              d={`M0 32 C215 ${32 - i * 27} 336 ${32 + i * 19} 500 32 S830 ${32 - i * 18} 1000 32`}
              stroke="currentColor"
              strokeWidth={i === 0 ? 1 : 2}
              strokeLinecap="round"
              strokeDasharray={i === 0 ? undefined : '0.1 7'}
              opacity={0.26 - 0.045 * Math.abs(i)}
              vectorEffect="non-scaling-stroke"
            />
          ))}
        </svg>
        <span className="relative grid size-16 place-items-center rounded-full border border-border bg-bg-card shadow-card">
          <HypequeryMascotIcon width={33} />
        </span>
      </div>
      <h2 className="home-section-title text-text max-w-[820px] mx-auto text-balance">
        Ship your analytics layer today
      </h2>
      <p className="mt-3.5 text-body text-text-muted max-w-[560px] mx-auto text-pretty">
        Open source, and it runs in your own backend.
      </p>
      <div className="mt-8 flex flex-wrap items-center justify-center gap-4">
        <Link
          href="/docs"
          className={marketing.primaryButton}
        >
          Get started <span aria-hidden="true">→</span>
        </Link>
      </div>
      <SetupCommand className="mt-4 justify-center" />
      <nav aria-label="Guides for evaluating hypequery" className="mt-8 text-sm text-text-muted">
        <p className="mb-3">Still evaluating?</p>
        <div className="flex flex-col items-center justify-center gap-3 sm:flex-row sm:gap-6">
          {GUIDE_LINKS.map(link => (
            <Link
              key={link.href}
              href={link.href}
              className="underline decoration-border-strong underline-offset-4 transition hover:text-accent hover:decoration-accent"
            >
              {link.label}
            </Link>
          ))}
        </div>
      </nav>
      {/* The same space below the last section as between sections. A spacer rather than
          responsive bottom padding: this site's CSS emits some base pb-* utilities after
          their sm: variants, so sm:pb-* can lose. */}
      <div aria-hidden="true" className={marketing.homeSectionSpacing} />
    </section>
  );
}
