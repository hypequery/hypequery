"use client";

import { useMemo } from "react";
import { CodeBlock, type CodeBlockProps, type CodeLanguage } from "@hypequery/embed/internal/ui";

import { formatCode, inferCodeLanguage } from "@/components/ui/code-format";

/**
 * The shared code block, for code the app writes: it works out the language and
 * lays out one-line JSON and SQL. The Copy button copies the code as shown.
 */
export function CopyableCodeBlock({
  language,
  ...props
}: Omit<CodeBlockProps, "language"> & {
  /** Inferred from the prefix, the label's file extension or the code when omitted. */
  language?: CodeLanguage;
}) {
  const { code, label, prefix } = props;
  const resolved = language ?? inferCodeLanguage(label ?? "", prefix, code);
  const shown = useMemo(() => formatCode(code, resolved), [code, resolved]);
  return <CodeBlock {...props} code={shown} language={resolved} />;
}
