import { isValidElement, type ReactNode } from "react";
import { CodeBlock } from "./code-block";
import type { CodeLanguage } from "./code-tokens";

/** What a fence may call each language the blocks colour. */
const FENCES: Record<string, CodeLanguage> = {
  sql: "sql",
  ts: "typescript",
  tsx: "typescript",
  typescript: "typescript",
  js: "typescript",
  jsx: "typescript",
  javascript: "typescript",
  py: "python",
  python: "python",
  json: "json",
  yaml: "yaml",
  yml: "yaml",
  sh: "shell",
  bash: "shell",
  shell: "shell",
};

/** The language a fence's name asks for; "constructor" and the like are not names we know. */
function languageOf(name = ""): CodeLanguage {
  const key = name.toLowerCase();
  return Object.hasOwn(FENCES, key) ? FENCES[key]! : "plain";
}

/** The text of a rendered code element, for showing and copying it exactly as written. */
function textOf(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) return textOf(node.props.children);
  return "";
}

/** A Markdown fence as a code block, coloured by the language it names. */
export function FencedCode({ children }: { children?: ReactNode }) {
  const name = isValidElement<{ className?: string }>(children)
    ? /language-(\w+)/.exec(children.props.className ?? "")?.[1]
    : undefined;
  return (
    <CodeBlock
      label={name ?? "code"}
      code={textOf(children).replace(/\n$/, "")}
      language={languageOf(name)}
    />
  );
}
