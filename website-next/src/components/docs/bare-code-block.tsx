import type { ComponentProps } from 'react';
import { CodeBlock, Pre } from 'fumadocs-ui/components/codeblock';

/** A code fence the page didn't wrap in `<CodeBlock>` itself (see `rehypeBareCodeBlocks`). */
export function BareCodeBlock({ children, ...props }: ComponentProps<typeof CodeBlock>) {
  return (
    <CodeBlock {...props}>
      <Pre>{children}</Pre>
    </CodeBlock>
  );
}
