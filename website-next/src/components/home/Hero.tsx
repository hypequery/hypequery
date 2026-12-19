import Link from 'next/link';
import { SiClaude, SiClickhouse, SiModelcontextprotocol, SiPython, SiReact, SiTypescript } from 'react-icons/si';
import { ArrowRight } from 'lucide-react';
import type { NpmDownloadCounts } from '@/lib/npm-downloads';
import { marketing } from '../ui/marketing';
import { NpmDownloadsBadge } from './NpmDownloadsBadge';
import { DataTrails } from './DataTrails';
import styles from './Hero.module.css';

const integrations = [
  { icon: SiClickhouse, color: '#faff69', title: 'ClickHouse', copy: 'Connect your database', href: '/docs/reference/connection' },
  { icon: SiTypescript, color: '#3178c6', title: 'TypeScript', copy: 'Define typed datasets', href: '/docs/datasets/overview' },
  { icon: SiPython, color: '#306998', title: 'Python', copy: 'Model data in Python', href: '/docs/python' },
  { icon: SiReact, color: '#0a98c8', title: 'React', copy: 'Build dashboards with hooks', href: '/docs/react/getting-started' },
  { icon: SiClaude, color: '#d9704e', title: 'Claude', copy: 'Ask about your metrics', href: '/docs/mcp/quickstart' },
  { icon: SiModelcontextprotocol, color: '#161625', title: 'MCP', copy: 'Expose tools to agents', href: '/docs/mcp/overview' },
];

export function Hero({ npmDownloads, stars }: { npmDownloads: NpmDownloadCounts; stars: number | null }) {
  return (
    <section className={styles.hero} aria-labelledby="home-title">
      <DataTrails className={styles.trails} />
      <div className={`${styles.layout} ${marketing.homeSectionSpacing}`}>
        <div className={styles.copy}>
          <h1 id="home-title">Connect ClickHouse<sup>®</sup>. <span>Ship analytics.</span></h1>
          <p>
            Define metrics once in code. Serve them to dashboards, APIs and AI agents from your own backend.
          </p>
          <div className={styles.actions}>
            <Link href="/docs" className={marketing.primaryButton}>
              Get started <ArrowRight size={17} />
            </Link>
          </div>
          <div className={styles.stats}>
            {npmDownloads && <NpmDownloadsBadge counts={npmDownloads} variant="stat" />}
            {stars !== null && (
              <a href="https://github.com/hypequery/hypequery/stargazers">
                <strong>{stars.toLocaleString('en-US')}</strong>GitHub stars
              </a>
            )}
            <a href="https://github.com/hypequery/hypequery">
              <strong>Apache 2.0</strong>open source
            </a>
          </div>
        </div>
      </div>
      <nav className={styles.integrations} aria-label="Explore hypequery integrations">
        {integrations.map(({ icon: Icon, color, title, copy, href }) => (
          <Link key={title} href={href} aria-label={`${title} — ${copy}`} style={{ color }}>
            <Icon aria-hidden="true" />
            <span className={styles.hint}><b>{title} ↗</b>{copy}</span>
          </Link>
        ))}
      </nav>
    </section>
  );
}
