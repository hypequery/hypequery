import { hasFullHistory } from '@/lib/sitemap/git-dates';
import { source } from '@/lib/meta';
import {
  DocsPage,
  PageLastUpdate,
  DocsBody,
  DocsDescription,
  DocsTitle,
} from 'fumadocs-ui/layouts/notebook/page';
import { notFound } from 'next/navigation';
import { LLMCopyButton, ViewOptions } from '@/components/page-actions';
import type { Metadata } from 'next';
import { absoluteUrl, ogImage } from '@/lib/site';
import { docsPageTitle } from '@/lib/docs-section-label';
import { softwareApplicationSchema, softwareSourceCodeSchema, WHAT_IS_URL } from '@/data/product';
import { breadcrumbJsonLd } from '@/lib/structured-data';
import { BARE_CODE_BLOCK } from '@/lib/rehype-bare-code-blocks';
import { BareCodeBlock } from '@/components/docs/bare-code-block';
import { searchTitle } from '@/lib/page-title';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string[] }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const page = source.getPage(slug);

  if (!page) {
    return {};
  }

  // TypeScript, Python, and Cloud share page names (Measures, Quick start), so the browser and search
  // title carries the section or a frontmatter `seoTitle`; the sidebar keeps the short name.
  const title = docsPageTitle(page);
  const description = page.data.description ?? 'Documentation for hypequery.';
  const markdownUrl = `/llms.mdx${page.url}`;

  return {
    title: searchTitle(title, ' | hypequery docs'),
    description,
    alternates: {
      canonical: absoluteUrl(page.url),
      // Advertise the clean Markdown copy so agents can fetch prose instead of HTML.
      types: { 'text/markdown': absoluteUrl(markdownUrl).toString() },
    },
    openGraph: {
      type: 'article',
      url: absoluteUrl(page.url),
      title: `${title} | hypequery docs`,
      description,
      images: ogImage(title),
    },
    twitter: {
      card: 'summary_large_image',
      title: `${title} | hypequery docs`,
      description,
    },
  };
}

export default async function Page({
  params,
}: {
  params: Promise<{ slug: string[] }>;
}) {
  const { slug } = await params;
  const page = source.getPage(slug);
  if (!page) notFound();

  const Body = page.data.body;
  // The page's last Git commit (Fumadocs collection), shown on the page and as dateModified.
  const lastModified = hasFullHistory() && page.data.lastModified ? new Date(page.data.lastModified) : undefined;
  const title = docsPageTitle(page);
  const articleSchema = {
    '@context': 'https://schema.org',
    '@type': 'TechArticle',
    headline: title,
    description: page.data.description ?? 'Documentation for hypequery.',
    url: absoluteUrl(page.url).toString(),
    ...(lastModified ? { dateModified: lastModified.toISOString().slice(0, 10) } : {}),
    author: { '@type': 'Organization', name: 'hypequery' },
    publisher: { '@type': 'Organization', name: 'hypequery', url: absoluteUrl('/').toString() },
  };
  const breadcrumbSchema = breadcrumbJsonLd(
    [{ label: 'Home', href: '/' }, { label: 'Docs', href: '/docs' }, { label: page.data.title }],
    page.url,
  );

  return (
    <DocsPage toc={page.data.toc} full={page.data.full}>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(articleSchema) }}
      />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(breadcrumbSchema) }} />
      {page.url === WHAT_IS_URL && (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify({
              '@context': 'https://schema.org',
              '@graph': [softwareApplicationSchema, softwareSourceCodeSchema],
            }),
          }}
        />
      )}
      <DocsTitle>{page.data.title}</DocsTitle>
      <DocsDescription>{page.data.description}</DocsDescription>
      <div className="flex flex-row gap-2 items-center border-b pt-2 pb-6 mb-4">
        <LLMCopyButton markdownUrl={`${page.url}.mdx`} />
        <ViewOptions
          markdownUrl={`${page.url}.mdx`}
          githubUrl={`https://github.com/hypequery/hypequery/blob/main/website-next/docs/${page.path}`}
        />
      </div>
      <DocsBody>
        <Body components={{ [BARE_CODE_BLOCK]: BareCodeBlock }} />
      </DocsBody>
      {lastModified && <PageLastUpdate date={lastModified} />}
    </DocsPage>
  );
}

export async function generateStaticParams() {
  return source.generateParams();
}
