"use client";
import { isValidElement, useState, type ReactNode } from "react";
import { RiCheckLine as Check, RiFileCopyLine as Copy } from "@remixicon/react";

/** The text of a rendered code element, for copying it exactly as shown. */
function textOf(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) return textOf(node.props.children);
  return "";
}

/** A fenced block: its language, a Copy button, and the code, scrollable sideways. */
export function CodeBlock({ children }: { children?: ReactNode }) {
  const [copied, setCopied] = useState(false);
  const code = isValidElement<{ className?: string; children?: ReactNode }>(children)
    ? children
    : null;
  const language = /language-(\w+)/.exec(code?.props.className ?? "")?.[1];
  const text = textOf(code?.props.children ?? children).replace(/\n$/, "");
  return (
    <div className="overflow-hidden rounded-lg border border-border bg-bg-alt">
      <div className="flex h-8 items-center justify-between border-b border-border px-3 text-xs text-text-dim">
        <span className="font-medium uppercase tracking-wide">{language ?? "code"}</span>
        <button
          type="button"
          aria-label={copied ? "Copied" : "Copy code"}
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-background hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => {
            void navigator.clipboard?.writeText(text).then(() => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1500);
            });
          }}
        >
          {copied ? (
            <Check aria-hidden className="size-3.5" />
          ) : (
            <Copy aria-hidden className="size-3.5" />
          )}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      {/* Real monospace inline: hosts (and the app's own pre rule) may set a proportional font. */}
      <pre
        className="overflow-x-auto px-3 py-2.5 text-base leading-relaxed"
        style={{ fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace" }}
      >
        {children}
      </pre>
    </div>
  );
}
