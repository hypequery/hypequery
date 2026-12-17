'use client';

import type { ComponentType } from 'react';
import Link from 'next/link';
import { Bot, Boxes, Database, HardDrive, SquareTerminal } from 'lucide-react';
import { RiOpenaiFill } from 'react-icons/ri';
import {
  SiAnthropic,
  SiBun,
  SiClaude,
  SiClickhouse,
  SiCloudflareworkers,
  SiCursor,
  SiDjango,
  SiExpress,
  SiFastapi,
  SiFastify,
  SiFlask,
  SiGunicorn,
  SiHono,
  SiJupyter,
  SiModelcontextprotocol,
  SiNextdotjs,
  SiNodedotjs,
  SiPydantic,
  SiPython,
  SiReactrouter,
  SiSvelte,
  SiTypescript,
  SiVercel,
} from 'react-icons/si';
import { trackEvent } from '@/lib/analytics';
import { RUNTIME_EXAMPLES, type RuntimeLanguage } from './runtimeExamples';
import { marketing } from '@/components/ui/marketing';
import { AGENT_GROUPS, DATABASE_GROUPS, type StackGroup } from './stackTargets';

type Icon = ComponentType<{ className?: string }>;

const ICONS: Record<string, Icon> = {
  nextjs: SiNextdotjs,
  'react-router': SiReactrouter,
  sveltekit: SiSvelte,
  express: SiExpress,
  fastify: SiFastify,
  hono: SiHono,
  workers: SiCloudflareworkers,
  'bun-deno': SiBun,
  'node-jobs': SiNodedotjs,
  fastapi: SiFastapi,
  django: SiDjango,
  flask: SiFlask,
  starlette: SiPython,
  servers: SiGunicorn,
  notebooks: SiJupyter,
  'ai-sdk': SiVercel,
  'anthropic-sdk': SiAnthropic,
  'openai-agents': RiOpenaiFill,
  'pydantic-ai': SiPydantic,
  claude: SiClaude,
  cursor: SiCursor,
  codex: SquareTerminal,
  'mcp-clients': SiModelcontextprotocol,
  'clickhouse-cloud': SiClickhouse,
  'self-hosted': HardDrive,
  chdb: Boxes,
};

const groups: Array<StackGroup & { column: string; icon: Icon }> = [
  ...(['typescript', 'python'] as const).map((language: RuntimeLanguage) => ({
    column: 'backend',
    icon: language === 'typescript' ? SiTypescript : SiPython,
    label: language === 'typescript' ? 'TypeScript' : 'Python',
    targets: RUNTIME_EXAMPLES.filter(example => example.language === language),
  })),
  ...AGENT_GROUPS.map(group => ({ ...group, column: 'agents', icon: group.id === 'sdk' ? Bot : SiModelcontextprotocol })),
  ...DATABASE_GROUPS.map(group => ({ ...group, column: 'database', icon: Database })),
];

export function RunsWhereYourAppRuns() {
  return (
    <section aria-labelledby="runs-where-title" className={`${marketing.container} ${marketing.homeSectionSpacing}`}>
      <div className="grid gap-8 lg:grid-cols-[1fr_2fr] lg:gap-16">
        <div>
          <h2 id="runs-where-title" className="home-section-title text-text">Runs where your app runs</h2>
          <p className="mt-4 max-w-lg text-base leading-7 text-text-muted">
            Install hypequery in your backend, connect to ClickHouse and give your agents access to the same datasets.
          </p>
        </div>
        <div className="divide-y divide-border border-y border-border">
          {groups.map(({ column, label, icon: GroupIcon, targets }) => (
            <div key={label} className="grid items-baseline gap-3 py-5 sm:grid-cols-[140px_1fr]">
              <h3 className="flex items-center gap-2 text-sm font-semibold text-text">
                <GroupIcon className="size-4 text-accent" aria-hidden="true" />
                {label}
              </h3>
              <ul className="flex flex-wrap gap-x-5 gap-y-3">
                {targets.map(({ id, name, detail, href }) => {
                  const Logo = ICONS[id];
                  return (
                    <li key={id} className="flex">
                      <Link
                        href={href}
                        title={detail}
                        onClick={() => trackEvent('runtime_link', { runtime: id, column, page: '/' })}
                        className="inline-flex items-center gap-1.5 whitespace-nowrap text-sm text-text-muted underline-offset-4 hover:text-accent hover:underline"
                      >
                        {Logo && <Logo className="size-4 shrink-0" aria-hidden="true" />}
                        {name}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
