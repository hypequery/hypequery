import type { UpgradeRule } from './rules.js';

/** One replacement of `[start, end)` in a file's text. */
export interface TextEdit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

export interface UpgradeFinding {
  /** Absolute path. */
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly start: number;
  readonly api: string;
  readonly rule: string;
  readonly replacement: string;
  readonly removedIn?: string;
  /** Present when the call can be rewritten without changing what it does. */
  readonly edit?: TextEdit;
}

export function findingFor(
  rule: UpgradeRule,
  api: string,
  position: Pick<UpgradeFinding, 'file' | 'line' | 'column' | 'start'>,
  edit?: TextEdit,
): UpgradeFinding {
  return {
    ...position, api, rule: rule.id, replacement: rule.replacement, removedIn: rule.removedIn, ...(edit ? { edit } : {}),
  };
}

/** Applies edits to one file's text, last first so earlier offsets stay valid. */
export function applyEdits(text: string, edits: readonly TextEdit[]): string {
  return [...edits]
    .sort((a, b) => b.start - a.start)
    .reduce((result, edit) => result.slice(0, edit.start) + edit.text + result.slice(edit.end), text);
}

export function sortFindings(findings: readonly UpgradeFinding[]): UpgradeFinding[] {
  return [...findings].sort((a, b) => a.file.localeCompare(b.file) || a.start - b.start);
}
