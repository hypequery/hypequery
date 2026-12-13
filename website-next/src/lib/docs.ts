import { defineDocs } from 'fumadocs-mdx/macro';
import { pageSchema } from 'fumadocs-core/source/schema';
import { z } from 'zod';

export const docs = defineDocs({
  dir: 'docs',
  docs: {
    async: false,
    schema: pageSchema.extend({
      title: z.string(),
      seoTitle: z.string().optional(),
    }),
    postprocess: { includeProcessedMarkdown: true },
    lastModified: true,
  },
});
