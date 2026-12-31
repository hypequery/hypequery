"use client";
import { useMemo, useState } from "react";
import { RiCheckLine as Check, RiFileCopyLine as Copy } from "@remixicon/react";
import { tokenizeCode, type CodeLanguage, type CodeTokenKind } from "./code-tokens";
import { cn } from "./utils";

const TOKEN_CLASS: Record<CodeTokenKind, string> = {
  comment: "text-code-comment italic",
  string: "text-code-string",
  keyword: "text-code-keyword",
  number: "text-code-number",
  command: "text-code-command",
  flag: "text-code-flag",
  variable: "text-code-variable",
  property: "text-code-property",
};

/**
 * Code with its language's colours, never wrapped unless it is plain text.
 * Every code block in the app and the embed renders through this, inside
 * `CodeBlock` or a surface's own chrome (tabs, panels).
 */
export function CodeView({
  code,
  language,
  prefix,
  wrap = false,
  className,
}: {
  code: string;
  language: CodeLanguage;
  prefix?: string | undefined;
  /** Wraps long lines of plain text (URLs, keys, prompts); code scrolls instead. */
  wrap?: boolean;
  className?: string | undefined;
}) {
  const tokens = useMemo(() => tokenizeCode(code, language), [code, language]);
  return (
    <pre
      className={cn(
        "px-4 py-3.5 font-code text-base leading-relaxed text-code-text",
        wrap && language === "plain" ? "whitespace-pre-wrap break-words" : "overflow-auto",
        className,
      )}
    >
      {/* Monospace here too: a page's own rule for `code` would win over the inherited font. */}
      <code className="font-code">
        {prefix ? <span className="select-none text-code-comment">{prefix}</span> : null}
        {tokens.map((token, index) =>
          token.kind ? (
            <span key={index} className={TOKEN_CLASS[token.kind]}>
              {token.text}
            </span>
          ) : (
            token.text
          ),
        )}
      </code>
    </pre>
  );
}

function CopyCode({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      aria-label={copied ? "Copied" : "Copy code"}
      className="inline-flex h-6 shrink-0 items-center gap-1.5 rounded px-2 text-base font-medium text-code-text/60 hover:bg-code-text/10 hover:text-code-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      onClick={() => {
        void navigator.clipboard?.writeText(code).then(
          () => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1500);
          },
          () => setCopied(false),
        );
      }}
    >
      {copied ? (
        <Check aria-hidden className="size-3.5" />
      ) : (
        <Copy aria-hidden className="size-3.5" />
      )}
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

export type CodeBlockProps = {
  /** Names the block in its header; without one, Copy sits in the corner. */
  label?: string | undefined;
  code: string;
  /** Syntax colours. */
  language: CodeLanguage;
  /** Shown before the code and never copied, e.g. a shell prompt. */
  prefix?: string | undefined;
  className?: string | undefined;
  /** Classes for the code area, e.g. a max height for long output. */
  bodyClassName?: string | undefined;
  /**
   * Wraps long lines of plain text (URLs, keys, prompts). Code in a language
   * never wraps: it scrolls, so its lines and indentation stay as written.
   */
  wrap?: boolean;
};

/** A code block with a Copy button, which copies the code as shown. */
export function CodeBlock({
  label,
  code,
  language,
  prefix,
  className,
  bodyClassName,
  wrap = false,
}: CodeBlockProps) {
  return (
    <div
      className={cn(
        "relative overflow-hidden rounded-md border border-border bg-bg-code text-code-text",
        className,
      )}
    >
      {label ? (
        <div className="flex items-center justify-between gap-2 border-b border-code-text/10 py-1 pl-4 pr-1.5">
          <span className="truncate text-base font-medium text-code-text/60">{label}</span>
          <CopyCode code={code} />
        </div>
      ) : (
        <div className="absolute right-1.5 top-1.5">
          <CopyCode code={code} />
        </div>
      )}
      <CodeView
        code={code}
        language={language}
        prefix={prefix}
        wrap={wrap}
        className={cn(!label && "pr-16", bodyClassName)}
      />
    </div>
  );
}
