import Link from 'next/link';
import { marketing } from '@/components/ui/marketing';

/** The problem, stated once, with the companies that built this layer themselves as proof. */
export function PatternCallout() {
  return (
    <section aria-labelledby="pattern-callout-title" className={`mx-auto max-w-[1280px] px-5 sm:px-8 ${marketing.homeSectionSpacing}`}>
      <div className="grid items-center gap-x-12 gap-y-4 border-y border-border max-md:py-6 md:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] md:py-7">
        <h2 id="pattern-callout-title" className="font-semibold leading-snug tracking-[-0.03em] text-text text-xl sm:text-2xl">
          Why build an analytics layer?
        </h2>
        <div>
          <p className="text-sm leading-6 text-text-muted sm:text-base">
            Uber, Cloudflare and Instacart each built a layer between ClickHouse and their applications.{' '}
            <Link
              href="/blog/seven-companies-one-pattern-why-every-scaled-clickhouse-deployment-looks-the-same"
              className="font-semibold text-accent underline-offset-4 hover:underline"
            >
              See how it works →
            </Link>
          </p>
        </div>
      </div>
    </section>
  );
}
