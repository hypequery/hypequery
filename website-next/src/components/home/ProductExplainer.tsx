'use client';

import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import { motion, useReducedMotion } from 'motion/react';
import * as Popover from '@radix-ui/react-popover';
import { ArrowUpRight, Bot, Braces, Code2, Database } from 'lucide-react';
import { SiClickhouse, SiModelcontextprotocol, SiPython, SiReact, SiTypescript } from 'react-icons/si';
import { HypequeryMascotIcon } from '../HypequeryMascotIcon';
import { marketing } from '../ui/marketing';
import './ProductExplainer.css';

const CONNECTIONS = [
  'M200 50 C200 110 600 75 600 150',
  'M600 50 V150',
  'M1000 50 C1000 110 600 75 600 150',
  'M600 150 C600 235 150 178 150 290',
  'M600 150 C600 235 450 178 450 290',
  'M600 150 C600 235 750 178 750 290',
  'M600 150 C600 235 1050 178 1050 290',
];

const surfaces = [
  {
    title: 'APIs',
    icon: Braces,
    description: 'Serve the orders dataset through an authenticated endpoint with an OpenAPI schema.',
    label: 'Build an API',
    href: '/docs/quick-start/api-and-dashboard',
    example: <code className="text-xs">{'{ "revenue": 128000 }'}</code>,
  },
  {
    title: 'Dashboards',
    icon: SiReact,
    description: 'Use a typed React hook to display revenue for the signed-in customer.',
    label: 'Build a dashboard',
    href: '/docs/quick-start/api-and-dashboard#add-a-react-dashboard',
    example: (
      <div className="flex items-center gap-4">
        <div><small className="block text-text-muted">Revenue</small><strong className="text-xl font-medium">$128,000</strong></div>
        <svg width="66" height="32" viewBox="0 0 66 32" fill="none" aria-hidden="true">
          <path d="M1 30L12 20L19 24L33 10L45 16L55 7L65 2" stroke="var(--accent)" strokeWidth="2" />
        </svg>
      </div>
    ),
  },
  {
    title: 'AI agents',
    icon: SiModelcontextprotocol,
    description: 'Connect Claude or ChatGPT over MCP. Each agent can query only the data you allow.',
    label: 'Connect an agent',
    href: '/docs/mcp/quickstart',
    example: <div><div className="text-text-muted">What was our revenue?</div><strong className="font-medium">You earned $128,000.</strong></div>,
  },
  {
    title: 'AI SDK tools',
    icon: Bot,
    description: 'Give your own agent typed tools to query metrics within the current customer’s account.',
    label: 'Add tools to your agent',
    href: '/docs/agents/quickstart',
    example: <code className="text-xs">orders.revenue <span className="text-accent">→</span> 128000</code>,
  },
];

const ENTRANCE = {
  hidden: { opacity: 0, y: 10 },
  visible: (delay: number) => ({
    opacity: 1,
    y: 0,
    transition: { duration: 0.5, delay, ease: [0.22, 1, 0.36, 1] as const },
  }),
};

const SOURCE_FIELDS = {
  orders: 'amount · created_at · customer_id',
  customers: 'plan · region · tenant_id',
  events: 'event · timestamp · tenant_id',
};

export function ProductExplainer({ modelCode }: { modelCode: ReactNode }) {
  const reducedMotion = useReducedMotion();
  const [activeConnection, setActiveConnection] = useState<number | null>(null);

  return (
    <section aria-labelledby="product-explainer-title" className={`overflow-x-clip mx-auto max-w-[1280px] px-5 sm:px-8 ${marketing.homeSectionSpacing}`}>
      <motion.div variants={ENTRANCE} initial={reducedMotion ? false : "hidden"} whileInView="visible" viewport={{ once: true, amount: 0.2 }} custom={0} className="mx-auto max-w-[660px] text-center">
        <h2 id="product-explainer-title" className="home-section-title text-text">One model behind every answer</h2>
        <p className="mx-auto mt-4 max-w-[570px] text-sm leading-6 text-text-muted sm:text-base">Define revenue as the sum of order amounts. Every interface uses that definition and filters orders to the same customer.</p>
      </motion.div>

      <motion.div variants={ENTRANCE} initial={reducedMotion ? false : "hidden"} whileInView="visible" viewport={{ once: true, amount: 0.2 }} custom={0.06} className="relative mt-9 h-[258px] max-lg:h-[234px] sm:mt-12" role="figure" aria-label="ClickHouse tables flow into a shared hypequery model, then into dashboards, APIs, and MCP agents">
        <div className="absolute inset-x-0 -top-1 flex items-center justify-center gap-2 text-[11px] text-text-muted">
          <SiClickhouse className="h-3.5 w-3.5 text-[#d6a500]" aria-hidden="true" />
          <span>ClickHouse Cloud, chDB, or self-hosted</span>
        </div>
        <svg className="absolute inset-0 h-full w-full overflow-visible" viewBox="0 0 1200 290" preserveAspectRatio="none" fill="none" aria-hidden="true">
          {CONNECTIONS.map((path, index) => (
            // On small screens the cards stack under the model, so only the centre line continues down to them.
            <g key={path} className={index >= 3 ? 'max-lg:hidden' : undefined}>
              <path d={path} className={`explainer-connection ${activeConnection === index ? 'is-active' : ''}`} stroke="var(--border-strong)" strokeWidth="1.4" vectorEffect="non-scaling-stroke" />
              <circle r="3" fill="var(--accent)" className="explainer-signal">
                <animateMotion path={path} dur="5s" begin={`-${index * 0.65}s`} repeatCount="indefinite" />
              </circle>
            </g>
          ))}
        </svg>
        <div className="absolute inset-x-0 top-[30px] grid grid-cols-3">
          {(['orders', 'customers', 'events'] as const).map((table, index) => (
            <div key={table} className="flex justify-center">
              <button type="button" aria-label={`Inspect ${table} fields`} onMouseEnter={() => setActiveConnection(index)} onMouseLeave={() => setActiveConnection(null)} onFocus={() => setActiveConnection(index)} onBlur={() => setActiveConnection(null)} className="explainer-source relative inline-flex items-center gap-2 rounded-lg border border-border bg-bg-card px-1.5 py-2 font-mono text-[10px] text-text-muted shadow-card sm:px-5 sm:text-xs"><Database className="h-3.5 w-3.5" aria-hidden="true" />{table}<span data-edge={index} className="explainer-source-detail" aria-hidden="true">{SOURCE_FIELDS[table]}</span></button>
            </div>
          ))}
        </div>
        <div className="explainer-model absolute left-1/2 top-[87px] max-lg:top-[78px] -translate-x-1/2 rounded-[22px] border border-border/60 bg-bg/80 p-2.5 shadow-[0_0_50px_var(--accent-soft)]">
          <span className="explainer-model-ripple" aria-hidden="true" />
          <span className="explainer-model-ripple" aria-hidden="true" />
          <span className="explainer-model-ripple" aria-hidden="true" />
          <Popover.Root>
          <Popover.Trigger asChild>
          <button type="button" aria-label="View the model's code" className="explainer-model-trigger relative flex min-w-[260px] items-center gap-3 rounded-xl border border-border-strong bg-bg-card px-5 py-4 text-left shadow-card transition hover:border-accent focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent">
            <HypequeryMascotIcon blink className="h-6 w-6 text-accent" aria-hidden="true" />
            <div><span className="block text-lg font-semibold tracking-tight text-text">hypequery</span><span className="block text-[11px] text-text-muted">Revenue · by tenant</span><span className="mt-1 inline-flex items-center gap-1 text-[10.5px] font-medium text-accent"><Code2 className="h-3 w-3" aria-hidden="true" />View the code</span></div>
            <div className="ml-auto flex flex-col gap-1.5" aria-label="Model built in TypeScript or Python"><SiTypescript className="h-3.5 w-3.5 text-[#3178c6]" title="TypeScript" /><SiPython className="h-3.5 w-3.5 text-[#3776ab]" title="Python" /></div>
          </button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content side="bottom" sideOffset={12} collisionPadding={{ top: 120, right: 16, bottom: 16, left: 16 }} className="z-40 max-h-[var(--radix-popover-content-available-height)] w-[min(460px,calc(100vw-32px))] overflow-auto rounded-xl border border-border-strong bg-bg-card p-4 shadow-xl outline-none">
              <div className="mb-3 flex items-center justify-between font-mono text-[10px] text-text-dim"><span>analytics/orders.ts</span><Link href="/docs/quick-start" className="font-sans text-[11px] font-medium text-accent hover:underline">Model your data →</Link></div>
              {modelCode}
            </Popover.Content>
          </Popover.Portal>
          </Popover.Root>
        </div>
      </motion.div>

      <div className="grid border-t border-border sm:grid-cols-2 lg:grid-cols-4">
        {surfaces.map(({ title, icon: Icon, description, example, href, label }, i) => (
          <Link
            key={title}
            href={href}
            onMouseEnter={() => setActiveConnection(i + 3)}
            onMouseLeave={() => setActiveConnection(null)}
            onFocus={() => setActiveConnection(i + 3)}
            onBlur={() => setActiveConnection(null)}
            className="group flex min-w-0 flex-col gap-4 border-b border-border px-4 py-6 transition hover:bg-bg-alt hover:no-underline sm:odd:border-r lg:border-r lg:last:border-r-0 xl:px-6"
          >
            <h3 className="flex items-center gap-2.5 text-xl font-medium tracking-tight">
              <Icon className="size-5 text-accent" aria-hidden="true" />{title}
            </h3>
            <div className="flex h-20 items-center justify-center rounded-lg border border-border bg-bg-card text-sm leading-6 transition group-hover:border-accent">
              {example}
            </div>
            <p className="text-sm leading-6 text-text-muted">{description}</p>
            <span className="mt-auto flex items-center gap-1 text-sm font-medium text-accent">
              {label}<ArrowUpRight size={14} />
            </span>
          </Link>
        ))}
      </div>
    </section>
  );
}
