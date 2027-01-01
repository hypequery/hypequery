import type { ComponentProps } from "react";
import ReactMarkdown, { type Components } from "react-markdown";

import { FencedCode } from "./fenced-code";
import { cn } from "./utils";

/**
 * Elements model output may use. Raw HTML is never rendered, and images are
 * left out on purpose: text from an untrusted source (e.g. a prompt-injected
 * schema comment) could otherwise make the browser fetch an attacker's URL
 * with data in it, without any click.
 */
const ALLOWED_ELEMENTS = [
  "p",
  "br",
  "strong",
  "em",
  "del",
  "code",
  "pre",
  "blockquote",
  "ul",
  "ol",
  "li",
  "a",
  "h1",
  "h2",
  "h3",
  "h4",
  "hr",
];

/** Links open in a new tab and pass no referrer; `react-markdown` already drops `javascript:` URLs. */
const components: Components = {
  a: ({ href, title, children }) => (
    <a href={href} title={title} target="_blank" rel="noopener noreferrer nofollow">
      {children}
    </a>
  ),
  pre: ({ children }) => <FencedCode>{children}</FencedCode>,
};

/** Element styles, applied from the wrapper so no element needs its own component. */
const PROSE = cn(
  "break-words",
  "[&>*+*]:mt-2 [&_li+li]:mt-0.5",
  "[&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5",
  "[&_h1]:font-semibold [&_h2]:font-semibold [&_h3]:font-medium [&_h4]:font-medium",
  "[&_a]:underline [&_a]:underline-offset-2",
  "[&_blockquote]:border-l-2 [&_blockquote]:border-border [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground",
  "[&_:not(pre)>code]:font-mono [&_:not(pre)>code]:text-[0.92em]",
  // Inline code reads as a token; code in a block keeps the block's own style.
  "[&_:not(pre)>code]:rounded [&_:not(pre)>code]:bg-bg-alt [&_:not(pre)>code]:px-1 [&_:not(pre)>code]:py-0.5",
  "[&_hr]:my-3 [&_hr]:border-border",
);

export type MarkdownProps = Omit<ComponentProps<"div">, "children"> & {
  /** Markdown source; raw HTML in it is shown as text. */
  readonly children: string;
};

/** Renders untrusted Markdown, such as an assistant's reply, with a safe subset of elements. */
function Markdown({ children, className, ...props }: MarkdownProps) {
  return (
    <div data-slot="markdown" className={cn(PROSE, className)} {...props}>
      <ReactMarkdown allowedElements={ALLOWED_ELEMENTS} unwrapDisallowed components={components}>
        {children}
      </ReactMarkdown>
    </div>
  );
}

export { Markdown };
