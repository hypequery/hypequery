import Link from 'next/link';
import { ArrowUpRight } from 'lucide-react';
import { SiGithub, SiX } from 'react-icons/si';
import { FaLinkedin } from 'react-icons/fa6';
import CookieSettingsButton from '@/components/CookieSettingsButton';
import ThemeToggle from '@/components/ThemeToggle';
import { HypequeryMascotIcon } from '@/components/HypequeryMascotIcon';

const sections = [
  {
    title: 'Product',
    links: [
      ['Query builder', '/clickhouse-query-builder'],
      ['Semantic layer', '/clickhouse-semantic-layer'],
      ['Embedded analytics', '/embedded-analytics'],
      ['Use cases', '/use-cases'],
    ],
  },
  {
    title: 'Developers',
    links: [
      ['Documentation', '/docs'],
      ['Examples', '/examples'],
      ['ClickHouse guides', '/clickhouse'],
      ['Changelog', '/changelog'],
    ],
  },
  {
    title: 'Company',
    links: [
      ['Blog', '/blog'],
      ['Contact', '/contact-us'],
      ['Book a call', 'https://cal.com/luke-reilly-jdi9su/hypequery-chat'],
    ],
  },
];

const socials = [
  { label: 'GitHub', href: 'https://github.com/hypequery/hypequery', Icon: SiGithub },
  { label: 'LinkedIn', href: 'https://www.linkedin.com/company/110435355/', Icon: FaLinkedin },
  { label: 'X', href: 'https://x.com/hypequery', Icon: SiX },
];

export default function Footer() {
  return (
    <footer className="border-t border-border bg-bg-alt/60 text-sm text-text-muted">
      <div className="mx-auto max-w-[1280px] px-5 pb-6 pt-12 sm:px-8">
        <div className="footer-grid">
          <div>
            <Link href="/" className="inline-flex items-center gap-2 font-mono text-lg font-bold tracking-tight text-text">
              <HypequeryMascotIcon className="h-7 w-auto text-accent" />
              hypequery
            </Link>
            <p className="mt-3 max-w-[240px] leading-6">Open-source analytics for ClickHouse.</p>
            <div className="mt-4 flex gap-4">
              {socials.map(({ label, href, Icon }) => (
                <a key={href} href={href} aria-label={label} target="_blank" rel="noreferrer" className="py-1 hover:text-accent">
                  <Icon size={17} aria-hidden="true" />
                </a>
              ))}
            </div>
          </div>
          {sections.map(({ title, links }) => (
            <nav key={title} aria-label={title}>
              <h2 className="mb-4 font-semibold text-text">{title}</h2>
              <ul className="space-y-3">
                {links.map(([label, href]) => (
                  <li key={href}>
                    {href.startsWith('https://') ? (
                      <a
                        href={href}
                        target="_blank"
                        rel="noreferrer"
                        data-umami-event="cta_click"
                        data-umami-event-target="book_call"
                        data-umami-event-location="footer"
                        className="inline-flex items-center gap-1 hover:text-accent"
                      >
                        {label}<ArrowUpRight size={14} aria-hidden="true" />
                      </a>
                    ) : (
                      <Link href={href} className="hover:text-accent">{label}</Link>
                    )}
                  </li>
                ))}
              </ul>
            </nav>
          ))}
        </div>
        <div className="footer-bottom mt-10 border-t border-border pt-5 text-xs">
          <span>
            © {new Date().getFullYear()} hypequery
            <span className="mt-1.5 block leading-relaxed">
              <a href="https://clickhouse.com/" className="underline underline-offset-2 hover:text-accent">ClickHouse</a>
              {' '}is a registered trademark of ClickHouse, Inc.
            </span>
          </span>
          <div className="flex flex-wrap items-center gap-5">
            <Link href="/privacy" className="hover:text-accent">Privacy</Link>
            <Link href="/terms" className="hover:text-accent">Terms</Link>
            <CookieSettingsButton />
          </div>
          <ThemeToggle />
        </div>
      </div>
    </footer>
  );
}
