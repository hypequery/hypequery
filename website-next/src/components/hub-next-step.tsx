import Link from 'next/link';
import type { ReactNode } from 'react';
import { SetupCommand } from '@/components/home/SetupCommand';
import { marketing } from '@/components/ui/marketing';

/** A mid-page next step for readers the comparison above just matched to hypequery. */
export function HubNextStep({ location, title, children }: { location: string; title: string; children: ReactNode }) {
  return (
    <section className={`${marketing.container} pb-14 sm:pb-20`}>
      <div className="rounded-xl border border-border-strong bg-bg-card p-6 shadow-card sm:p-8">
        <h2 className="max-w-[760px] text-balance text-2xl font-normal tracking-[-0.03em] text-text">{title}</h2>
        <div className="mt-3 max-w-[760px] text-sm leading-6 text-text-muted">{children}</div>
        <SetupCommand className="mt-5" location={location} />
        <Link
          href="/docs/quick-start"
          data-umami-event="cta_click"
          data-umami-event-target="docs_quick_start"
          data-umami-event-location={location}
          className={`mt-5 ${marketing.primaryButton}`}
        >
          Open the quick start <span aria-hidden="true">→</span>
        </Link>
      </div>
    </section>
  );
}
