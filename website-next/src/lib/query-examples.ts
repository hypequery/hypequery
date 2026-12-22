const QUERY_FENCE = /^\s*(```|~~~)\s*(sql|ts|tsx|typescript|py|python)\b/im;

/**
 * Whether a post's Markdown shows a query a reader could run: a SQL, TypeScript
 * or Python code block. Blog CTAs only talk about "these queries" when it does.
 */
export function hasQueryExamples(markdown: string): boolean {
  return QUERY_FENCE.test(markdown);
}
