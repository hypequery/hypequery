import { getPostBySlug } from '@/lib/blog';
import { notFound, redirect } from 'next/navigation';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import MarkdownContent from '@/components/MarkdownContent';
import { markdownFaq } from '@/lib/markdown-faq';
import { faqPageSchema } from '@/lib/faq-schema';
import RelatedContent, { type RelatedContentLink } from '@/components/RelatedContent';
import { ArticleCta, ArticleIntroCta } from '@/components/ArticleCta';
import { hasQueryExamples } from '@/lib/query-examples';
import type { Metadata } from 'next';
import { getPosts } from '@/lib/blog';
import { absoluteUrl } from '@/lib/site';
import { comparePageBySlug } from '@/data/compare-pages';
import Newsletter from '@/components/Newsletter';
import { DEFAULT_BLOG_AUTHOR, blogAuthorName } from '@/lib/blog-author';
import { hubForPost } from '@/lib/blog-hub';
import { searchTitle } from '@/lib/page-title';

export async function generateStaticParams() {
  const posts = await getPosts();
  return posts.map((post) => ({ slug: post.slug }));
}

function getRelatedLinks(slug: string): RelatedContentLink[] {
  if (slug === 'hypequery-vs-clickhouse-client' || slug === 'hypequery-vs-kysely') {
    return [
      {
        href: '/compare',
        title: 'Compare more options',
        description: 'See the full comparison hub for ClickHouse TypeScript decision guides.',
      },
      {
        href: '/clickhouse-query-builder',
        title: 'ClickHouse query builder',
        description: 'Move from evaluation into the product page for the query-builder workflow.',
      },
      {
        href: '/clickhouse-typescript',
        title: 'ClickHouse TypeScript',
        description: 'See the broader TypeScript workflow beyond the direct tool comparison.',
      },
    ];
  }

  if (
    slug.includes('ai-sdk') ||
    slug.includes('ai-chat') ||
    slug.includes('ai-agent') ||
    slug === 'agentic-analytics' ||
    slug === 'text-to-sql-vs-semantic-layer'
  ) {
    return [
      {
        href: '/clickhouse-ai',
        title: 'AI analytics chat for ClickHouse',
        description: 'The product page for governed ClickHouse tools in the Vercel AI SDK, Anthropic SDK and OpenAI Agents SDK.',
      },
      {
        href: '/docs/agents/ai-sdk',
        title: 'Vercel AI SDK docs',
        description: 'streamText, generateText, useChat and every hypequeryTools() option.',
      },
      {
        href: '/semantic-layer/ai-agents',
        title: 'Semantic layer for AI agents',
        description: 'Why agents need named metrics instead of raw text-to-SQL.',
      },
    ];
  }

  if (slug.includes('nextjs')) {
    return [
      {
        href: '/clickhouse-nextjs',
        title: 'ClickHouse Next.js',
        description: 'The framework guide for App Router, server execution, and typed analytics handlers.',
      },
      {
        href: '/clickhouse-react',
        title: 'ClickHouse React',
        description: 'Continue into typed hooks and client-side analytics consumption patterns.',
      },
      {
        href: '/compare/hypequery-vs-clickhouse-client',
        title: 'hypequery vs @clickhouse/client',
        description: 'If you are still evaluating the stack shape, compare the low-level client path against hypequery.',
      },
    ];
  }

  if (slug.includes('mcp')) {
    return [
      {
        href: '/clickhouse-mcp',
        title: 'ClickHouse MCP',
        description: 'The product page for structured AI-agent access to ClickHouse.',
      },
      {
        href: '/docs/http-openapi',
        title: 'HTTP and OpenAPI docs',
        description: 'See how typed query definitions become documented HTTP endpoints.',
      },
      {
        href: '/clickhouse-query-builder',
        title: 'ClickHouse query builder',
        description: 'The query-builder layer that powers the MCP-safe workflow.',
      },
    ];
  }

  if (slug.includes('react')) {
    return [
      {
        href: '/clickhouse-react',
        title: 'ClickHouse React',
        description: 'The React-specific guide for generated hooks and shared query contracts.',
      },
      {
        href: '/clickhouse-nextjs',
        title: 'ClickHouse Next.js',
        description: 'Pair the React hook layer with a server-side ClickHouse architecture.',
      },
      {
        href: '/compare',
        title: 'Compare options',
        description: 'If you are still deciding on the stack, start with the comparison hub.',
      },
    ];
  }

  return [
    {
      href: '/clickhouse-typescript',
      title: 'ClickHouse TypeScript',
      description: 'The main guide to generated schema types, reusable queries, and typed APIs.',
    },
    {
      href: '/clickhouse-analytics',
      title: 'ClickHouse analytics',
      description: 'The architecture-level guide for building a reusable analytics layer.',
    },
    {
      href: '/compare',
      title: 'Compare options',
      description: 'Move into side-by-side decision guides if you are still evaluating the tooling.',
    },
  ];
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const comparePage = comparePageBySlug[slug as keyof typeof comparePageBySlug];

  if (comparePage) {
    redirect(comparePage.href);
  }

  const post = await getPostBySlug(slug);

  if (!post) {
    return {};
  }

  const title = post.data.seoTitle ?? post.data.title;
  const description = post.data.seoDescription ?? post.data.description ?? 'Read the latest hypequery article.';
  const url = absoluteUrl(`/blog/${post.slug}`);

  return {
    title: searchTitle(title),
    description,
    alternates: {
      canonical: url,
    },
    openGraph: {
      type: 'article',
      url,
      title,
      description,
      publishedTime: post.data.date,
      tags: post.data.tags,
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
    },
  };
}

export default async function BlogPostPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const comparePage = comparePageBySlug[slug as keyof typeof comparePageBySlug];

  if (comparePage) {
    redirect(comparePage.href);
  }

  const post = await getPostBySlug(slug);

  if (!post) {
    notFound();
  }

  const { data, content } = post;
  const publishDate = data.date;
  // Show an "Updated" date only when the post changed on a later day than it was published.
  const updatedDate =
    data.updated && publishDate && data.updated.slice(0, 10) > publishDate.slice(0, 10) ? data.updated : undefined;
  const articleUrl = absoluteUrl(`/blog/${post.slug}`).toString();
  const relatedLinks = getRelatedLinks(post.slug);
  const hub = hubForPost(data.tags);
  const language = /python/i.test(`${post.slug} ${data.title}`) ? 'python' : 'typescript';
  const hasQueries = hasQueryExamples(content);
  // A "Quick answers" or "FAQ" section in the post, as FAQPage data.
  const faqItems = markdownFaq(post.content);
  const articleSchema = {
    '@context': 'https://schema.org',
    '@type': 'BlogPosting',
    '@id': `${articleUrl}#blog-posting`,
    headline: data.title,
    description: data.description ?? undefined,
    datePublished: publishDate ?? undefined,
    dateModified: updatedDate ?? publishDate ?? undefined,
    url: articleUrl,
    mainEntityOfPage: {
      '@type': 'WebPage',
      '@id': articleUrl,
    },
    author: data.author
      ? { '@type': 'Person', name: data.author }
      : { '@type': 'Person', ...DEFAULT_BLOG_AUTHOR },
    publisher: {
      '@type': 'Organization',
      '@id': absoluteUrl('/#organization').toString(),
      name: 'hypequery',
      url: absoluteUrl('/').toString(),
      logo: {
        '@type': 'ImageObject',
        url: absoluteUrl('/logo.png').toString(),
        width: 1378,
        height: 400,
      },
    },
  };

  return (
    <div className="mx-auto max-w-4xl px-4 pb-24 pt-8 lg:px-8">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(articleSchema) }} />
      {faqItems.length > 0 ? (
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(faqPageSchema(faqItems)) }} />
      ) : null}
      <div className="mb-8">
        <Link
          href="/blog"
          className="inline-flex items-center gap-2 text-sm text-gray-600 hover:text-gray-900 dark:text-gray-400 dark:hover:text-gray-100"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to Blog
        </Link>
      </div>

      <article>
        <div className="mb-8">
          <div className="flex flex-wrap items-center gap-2 text-sm text-gray-500 dark:text-gray-400">
            <time dateTime={publishDate ?? ''}>
              {new Date(publishDate ?? '1970-01-01T00:00:00.000Z').toLocaleDateString('en-US', {
                year: 'numeric',
                month: 'long',
                day: 'numeric',
              })}
            </time>
            {updatedDate ? (
              <>
                <span aria-hidden="true">·</span>
                <span>
                  Updated{' '}
                  <time dateTime={updatedDate}>
                    {new Date(updatedDate).toLocaleDateString('en-US', {
                      year: 'numeric',
                      month: 'long',
                      day: 'numeric',
                    })}
                  </time>
                </span>
              </>
            ) : null}
            <span aria-hidden="true">·</span>
            {data.author ? (
              <span>By {blogAuthorName(data.author)}</span>
            ) : (
              <span>
                By{' '}
                <a href={DEFAULT_BLOG_AUTHOR.url} rel="author noreferrer" target="_blank" className="underline underline-offset-2 hover:text-gray-900 dark:hover:text-gray-100">
                  {DEFAULT_BLOG_AUTHOR.name}
                </a>
              </span>
            )}
          </div>
          <h1 className="mt-3 text-4xl font-bold tracking-tight text-gray-900 dark:text-gray-100 sm:text-5xl">
            {data.title}
          </h1>
          {data.description && (
            <p className="mt-4 text-xl text-gray-600 dark:text-gray-300">
              {data.description}
            </p>
          )}
          <p className="mt-4 text-sm text-gray-500 dark:text-gray-400">
            Part of:{' '}
            <Link href={hub.href} className="font-medium text-gray-700 underline underline-offset-2 hover:text-gray-900 dark:text-gray-300 dark:hover:text-gray-100">
              {hub.label}
            </Link>
          </p>
          <ArticleIntroCta language={language} hasQueries={hasQueries} />
        </div>

        <div className="prose prose-gray dark:prose-invert max-w-none">
          <MarkdownContent content={content} />
        </div>
      </article>
      {/* Outside the article, so readers and agents that extract the main content get the post alone. */}
      <aside aria-label="More from hypequery">
        <ArticleCta language={language} hasQueries={hasQueries} />
        <Newsletter className="mt-14" />
        <RelatedContent links={relatedLinks} />
      </aside>
    </div>
  );
}
