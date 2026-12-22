"use client";

import { useMemo } from "react";

import { CopyButton } from "@/components/ui/copy-button";
import {
  formatCode,
  inferCodeLanguage,
  tokenizeCode,
  type CodeLanguage,
  type CodeTokenKind,
} from "@/components/ui/code-tokens";
import { cn } from "@/lib/utils";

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
 * Code with its language's colours, formatted (JSON pretty-printed) and never
 * wrapped unless it is plain text. Every code block in the app renders through
 * this, inside `CopyableCodeBlock` or a surface's own chrome (tabs, panels).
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
  prefix?: string;
  /** Wraps long lines of plain text (URLs, keys, prompts); code scrolls instead. */
  wrap?: boolean;
  className?: string;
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
      <code>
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

/** A code block with a label and a Copy button, which copies the code as shown. */
export function CopyableCodeBlock({
  label,
  code,
  prefix,
  language,
  className,
  bodyClassName,
  wrap = false,
}: {
  /** Names the block in its header; without one, Copy sits in the corner. */
  label?: string;
  code: string;
  prefix?: string;
  /** Syntax colours; inferred from the prefix, the label's file extension or the code when omitted. */
  language?: CodeLanguage;
  className?: string;
  /** Classes for the code area, e.g. a max height for long output. */
  bodyClassName?: string;
  /**
   * Wraps long lines of plain text (URLs, keys, prompts). Code in a language
   * never wraps: it scrolls, so its lines and indentation stay as written.
   */
  wrap?: boolean;
}) {
  const resolved = language ?? inferCodeLanguage(label ?? "", prefix, code);
  const shown = useMemo(() => formatCode(code, resolved), [code, resolved]);
  const copy = (
    <CopyButton
      value={shown}
      className="h-6 px-2 text-code-text/60 hover:bg-code-text/10 hover:text-code-text"
    />
  );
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
          {copy}
        </div>
      ) : (
        <div className="absolute right-1.5 top-1.5">{copy}</div>
      )}
      <CodeView
        code={shown}
        language={resolved}
        prefix={prefix}
        wrap={wrap}
        className={cn(!label && "pr-16", bodyClassName)}
      />
    </div>
  );
}
