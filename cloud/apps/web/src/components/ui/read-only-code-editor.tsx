"use client";

import { javascript } from "@codemirror/lang-javascript";
import { oneDark } from "@codemirror/theme-one-dark";
import CodeMirror from "@uiw/react-codemirror";

export type CodeLanguage = "javascript" | "javascript-react" | "typescript" | "typescript-react";

const languageExtensions: Record<CodeLanguage, ReturnType<typeof javascript>[]> = {
  javascript: [javascript()],
  "javascript-react": [javascript({ jsx: true })],
  typescript: [javascript({ typescript: true })],
  "typescript-react": [javascript({ jsx: true, typescript: true })],
};

export function ReadOnlyCodeEditor({
  value,
  ariaLabel,
  language = "typescript",
  className,
}: {
  value: string;
  ariaLabel: string;
  language?: CodeLanguage;
  className?: string;
}) {
  return (
    <CodeMirror
      value={value}
      aria-label={ariaLabel}
      height="100%"
      minHeight="0"
      theme={oneDark}
      extensions={languageExtensions[language]}
      editable={false}
      readOnly
      basicSetup={{
        autocompletion: false,
        bracketMatching: true,
        closeBrackets: false,
        foldGutter: true,
        highlightActiveLine: true,
        highlightActiveLineGutter: true,
        lineNumbers: true,
        searchKeymap: true,
      }}
      className={`min-h-0 overflow-hidden ${className ?? ""}`}
    />
  );
}
