import { defineConfig } from 'fumadocs-mdx/config';
import { rehypeBareCodeBlocks } from './src/lib/rehype-bare-code-blocks';

export default defineConfig({
  // After Fumadocs' own plugins, so a fence is already highlighted.
  mdxOptions: { rehypePlugins: (plugins) => [...plugins, rehypeBareCodeBlocks] },
});
