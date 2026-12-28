type HastNode = { type: string; tagName?: string; name?: string | null; children?: HastNode[] };

/** The element name a bare code fence gets. The docs page renders it as a code block. */
export const BARE_CODE_BLOCK = 'docs-code-block';

/**
 * Names the code fences a docs page doesn't wrap in `<CodeBlock>` itself. Without a wrapper a fence has no frame or
 * copy button and each line takes the inline code style; a plain Markdown page can't write the wrapper at all.
 */
export function rehypeBareCodeBlocks() {
  return (tree: HastNode) => rename(tree, false);
}

function rename(node: HastNode, wrapped: boolean) {
  if (node.type === 'element' && node.tagName === 'pre' && !wrapped) node.tagName = BARE_CODE_BLOCK;
  const inside = wrapped || node.name === 'CodeBlock';
  for (const child of node.children ?? []) rename(child, inside);
}
