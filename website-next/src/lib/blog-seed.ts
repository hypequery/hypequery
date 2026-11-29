import fs from 'fs';
import path from 'path';
import matter from 'gray-matter';

// The Markdown posts in content/blog, read from disk. Kept apart from
// blog-cms.ts so scripts/generate-seed-posts.mts can load it on its own.

export type BlogStatus = 'draft' | 'review' | 'published';

export interface BlogPostRecord {
  id: string;
  slug: string;
  title: string;
  description: string | null;
  body: string;
  status: BlogStatus;
  author: string | null;
  tags: string[];
  seoTitle: string | null;
  seoDescription: string | null;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
  source: 'seed' | 'cms';
}

const seedBlogDir = path.join(process.cwd(), 'content/blog');

export function normalizeStatus(value: unknown): BlogStatus {
  if (value === 'published' || value === 'review') {
    return value;
  }

  return 'draft';
}

function isValidDate(date: Date) {
  return !Number.isNaN(date.getTime());
}

export function normalizeDate(value: unknown) {
  if (value instanceof Date) {
    return isValidDate(value) ? value.toISOString() : null;
  }

  if (typeof value === 'number') {
    const date = new Date(value);
    return isValidDate(date) ? date.toISOString() : null;
  }

  if (typeof value !== 'string' || value.length === 0) {
    return null;
  }

  const date = new Date(value);
  return isValidDate(date) ? date.toISOString() : null;
}

export function sanitizeSlug(input: string) {
  return input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function getSlugFromFilename(filename: string, explicitSlug?: unknown) {
  if (typeof explicitSlug === 'string' && explicitSlug.length > 0) {
    return sanitizeSlug(explicitSlug);
  }

  return sanitizeSlug(
    filename
      .replace(/^\d{4}-\d{2}-\d{2}-/, '')
      .replace(/\.(md|mdx)$/, ''),
  );
}

/** Whether the Markdown posts are on disk. They are not inside a Cloudflare Worker. */
export function hasSeedPostsOnDisk() {
  return fs.existsSync(seedBlogDir);
}

export function readSeedPostsFromDisk(): BlogPostRecord[] {
  if (!hasSeedPostsOnDisk()) {
    return [];
  }

  const files = fs
    .readdirSync(seedBlogDir)
    .filter((file) => file.endsWith('.md') || file.endsWith('.mdx'));

  return files.map((filename) => {
    const filePath = path.join(seedBlogDir, filename);
    const fileContent = fs.readFileSync(filePath, 'utf-8');
    const { data, content } = matter(fileContent);

    const slug = getSlugFromFilename(filename, data.slug);
    const publishedAt = normalizeDate(data.date ?? data.pubDate);
    const createdAt = publishedAt ?? '1970-01-01T00:00:00.000Z';
    const updatedAt = normalizeDate(data.updatedAt ?? data.updated ?? data.modifiedAt) ?? createdAt;

    return {
      // deterministic id so seed posts merged at read time keep a stable identity
      id: `seed-${slug}`,
      slug,
      title: typeof data.title === 'string' ? data.title : slug,
      description: typeof data.description === 'string' ? data.description : null,
      body: content,
      status: normalizeStatus(data.status ?? 'published'),
      author: typeof data.author === 'string' ? data.author : null,
      tags: Array.isArray(data.tags) ? data.tags.filter((item): item is string => typeof item === 'string') : [],
      seoTitle: typeof data.seoTitle === 'string' ? data.seoTitle : null,
      seoDescription: typeof data.seoDescription === 'string' ? data.seoDescription : null,
      publishedAt: publishedAt ?? createdAt,
      createdAt,
      updatedAt,
      source: 'seed',
    };
  });
}
