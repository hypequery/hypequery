import Link from 'next/link';
import { SetupCommand, type Language } from '@/components/home/SetupCommand';
import { marketing } from '@/components/ui/marketing';

const QUICK_START: Record<Language, { href: string; target: string }> = {
  typescript: { href: '/docs/quick-start', target: 'docs_quick_start' },
  python: { href: '/docs/quick-start#python', target: 'docs_python_quick_start' },
};

// Readers arrive from a ClickHouse how-to search, so the pitch starts from the query they came to write.
const PITCH: Record<Language, { intro: string; heading: string; body: string }> = {
  typescript: {
    intro:
      'runs ClickHouse queries like these from TypeScript, with types generated from your schema, so a wrong column fails at compile time.',
    heading: 'Run these queries type-checked from TypeScript',
    body: 'hypequery reads your ClickHouse schema and generates types, so column names and result rows are checked by the compiler. Name a query or metric once, then call it from your API, dashboards or AI agents.',
  },
  python: {
    intro:
      'runs ClickHouse queries like these from Python, with your metrics defined once in code instead of copied between scripts.',
    heading: 'Run these queries from your Python code',
    body: 'hypequery reads your ClickHouse schema and turns queries and metrics into Python you import. Define them once, then serve the same definitions to your API, dashboards or AI agents.',
  },
};

/** One line under a blog post's intro that names the product and links to the quick start. */
export function ArticleIntroCta({ language }: { language: Language }) {
  const quickStart = QUICK_START[language];
  const pitch = PITCH[language];

  return (
    <aside
      aria-label="About hypequery"
      className="not-prose mt-6 rounded-lg border border-border bg-bg-card px-4 py-3 text-sm leading-6 text-text-muted"
    >
      <span className="font-semibold text-text">hypequery</span> {pitch.intro}{' '}
      <Link
        href={quickStart.href}
        data-umami-event="cta_click"
        data-umami-event-target={quickStart.target}
        data-umami-event-location="blog_post_intro"
        className="font-semibold text-accent hover:underline"
      >
        Open the quick start <span aria-hidden="true">→</span>
      </Link>
    </aside>
  );
}

/** The "do this with hypequery" block at the end of every blog post. */
export function ArticleCta({ language }: { language: Language }) {
  const quickStart = QUICK_START[language];
  const pitch = PITCH[language];

  return (
    <section className="not-prose mt-12 rounded-xl border border-border bg-bg-card p-6 shadow-card sm:p-8">
      <p className={marketing.eyebrow}>Do this with hypequery</p>
      <h2 className="mt-3 text-2xl font-medium tracking-tight text-text">{pitch.heading}</h2>
      <p className="mt-3 max-w-2xl text-sm leading-7 text-text-muted">{pitch.body}</p>
      <div className="mt-6 flex flex-wrap items-center gap-3">
        <Link
          href={quickStart.href}
          data-umami-event="cta_click"
          data-umami-event-target={quickStart.target}
          data-umami-event-location="blog_post_end"
          className={marketing.primaryButton}
        >
          Open the quick start <span aria-hidden="true">→</span>
        </Link>
        <a
          href="https://github.com/hypequery/hypequery"
          target="_blank"
          rel="noreferrer"
          data-umami-event="cta_click"
          data-umami-event-target="github_repo"
          data-umami-event-location="blog_post_end"
          className={marketing.secondaryButton}
        >
          Star on GitHub
        </a>
      </div>
      <SetupCommand className="mt-4" defaultLanguage={language} location="blog_post_end" />
    </section>
  );
}
