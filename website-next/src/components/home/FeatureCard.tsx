import type { ReactNode } from 'react';
import { ArrowUpRight } from 'lucide-react';
import Link from 'next/link';

type Feature = { title: string; description: string; href: string; art: ReactNode };

export function FeatureCard({ title, description, href, art }: Feature) {
  return (
    <Link
      href={href}
      className="group grid grid-cols-[48px_1fr] content-start gap-x-4 border-t border-border-strong py-6 hover:no-underline focus-visible:outline-2 focus-visible:outline-accent sm:py-8"
    >
      <svg
        viewBox="0 0 64 48"
        width="48"
        height="36"
        className="row-span-2 text-accent"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
        aria-hidden="true"
      >
        {art}
      </svg>
      <h3 className="flex items-center justify-between gap-2 text-lg xl:text-xl font-semibold tracking-tight text-text group-hover:text-accent">
        {title}
        <ArrowUpRight size={17} className="shrink-0 text-text-dim group-hover:text-accent" aria-hidden="true" />
      </h3>
      <p className="mt-2 text-sm leading-6 text-text-muted lg:text-[15px]">{description}</p>
    </Link>
  );
}
