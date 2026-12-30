import { HypequeryError } from '../errors/hypequery-error.js';
import { emitProcessWarning } from './process-warning.js';

export interface IdentifierPolicy {
  /**
   * `enforce` (the default) throws a `HypequeryError` with the code
   * `INVALID_IDENTIFIER` for a name that is not a valid identifier; `warn` sends
   * it and emits one process warning per name; `off` checks nothing.
   */
  mode?: 'off' | 'warn' | 'enforce';
}

export const IDENTIFIER_POLICY_WARNING_CODE = 'HYPEQUERY_INVALID_IDENTIFIER';

/** Where a name was used, as the diagnostic describes it. */
export type IdentifierKind = 'table' | 'column' | 'alias' | 'selection';

/** Checks one or more names passed to a builder method. */
export type IdentifierChecker = (kind: IdentifierKind, names: string | readonly string[]) => void;

const PART = '(?:[A-Za-z_][A-Za-z0-9_]*|`(?:[^`\\\\]|\\\\[^]|``)+`|"(?:[^"\\\\]|\\\\[^]|"")+")';
const PATH = `${PART}(?:\\.${PART})*`;
const IDENTIFIER_PATH = new RegExp(`^${PATH}$`);
const SELECTION = new RegExp(`^(?:\\*|${PATH}(?:\\.\\*|\\s+[Aa][Ss]\\s+${PART})?)$`);

/**
 * True when `name` is a dot-separated path whose parts are each a plain
 * identifier or quoted, as `quoteIdentifier()` returns them. A selection may
 * also be `*`, `table.*` or `column AS alias`.
 */
export function isValidIdentifier(name: string, kind: IdentifierKind = 'column'): boolean {
  return (kind === 'selection' ? SELECTION : IDENTIFIER_PATH).test(name);
}

/** Returns a checker for the names given to a builder, or undefined when the policy is off. */
export function createIdentifierChecker(policy: IdentifierPolicy = {}): IdentifierChecker | undefined {
  const mode = policy.mode ?? 'enforce';
  if (mode === 'off') return undefined;
  const warned = new Set<string>();

  return (kind, names) => {
    for (const name of typeof names === 'string' ? [names] : names) {
      if (isValidIdentifier(name, kind)) continue;
      const label = kind === 'selection' ? 'column' : kind;
      const problem = `${JSON.stringify(name)} is not a valid ${label} name. `
        + 'Quote a name with quoteIdentifier(), or use an expression helper such as rawAs() for SQL.';
      if (mode === 'enforce') throw new HypequeryError('INVALID_IDENTIFIER', problem);
      const key = `${label}:${name}`;
      // A name may come from a request, so the set must not grow without bound.
      if (warned.has(key) || warned.size >= 100) continue;
      warned.add(key);
      emitProcessWarning(`${problem} It is still sent as written.`, IDENTIFIER_POLICY_WARNING_CODE);
    }
  };
}
