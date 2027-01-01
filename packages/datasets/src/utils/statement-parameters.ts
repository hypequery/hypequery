import type { DatasetSqlBoundParameter, DatasetSqlDialectRules, DatasetSqlParameterType } from '../dataset-sql-dialect.js';

/** A compiled builder statement: SQL with positional `?` markers and their values. */
export interface BuilderStatement {
  readonly sql: string;
  readonly parameters: readonly unknown[];
}

/** A query builder, as far as embedding its compiled statement is concerned. */
export interface EmbeddableBuilder {
  toSQLWithParams?(): BuilderStatement;
  toSQLWithPlaceholders?(placeholder: (value: unknown) => string): string;
}

/**
 * A builder's statement with positional `?` placeholders. `toSQLWithParams` is
 * preferred so existing builders are called as before; `@hypequery/clickhouse`
 * 3.0 drops it, and the same text comes from `toSQLWithPlaceholders`.
 */
export function positionalBuilderStatement(builder: EmbeddableBuilder): RenderedStatement {
  if (typeof builder.toSQLWithParams === 'function') {
    return builder.toSQLWithParams() as RenderedStatement;
  }
  if (typeof builder.toSQLWithPlaceholders !== 'function') {
    throw new Error('The query builder must implement toSQLWithParams or toSQLWithPlaceholders.');
  }
  const parameters: unknown[] = [];
  const sql = builder.toSQLWithPlaceholders(value => {
    parameters.push(value);
    return '?';
  });
  return { sql, parameters };
}

/** An executable statement, rendered for its dialect. */
export interface RenderedStatement {
  sql: string;
  parameters: unknown[];
}

/**
 * Planner output that still carries markers. Not executable: only
 * {@link renderStatement} turns it into SQL, so markers cannot reach callers.
 */
export interface PlannedStatement {
  readonly text: string;
  readonly parameters: StatementParameters;
}

// Private-use code points never appear in generated SQL, and the nonce makes
// a marker unforgeable by any text that reaches a statement.
const OPEN = '\uE000';
const CLOSE = '\uE001';
const MARKER = /\uE000([0-9a-f]+):([vb]):(\d+)\uE001/g;

function createNonce(): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(8));
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Owns every value bound into one statement family (a statement and its
 * preflight statements). Values are bound behind opaque markers; the dialect
 * spells placeholders once, at render time, in the order the markers appear
 * in the final text. See specs/datasets/0001-statement-parameters.md.
 */
export class StatementParameters {
  private readonly nonce = createNonce();
  private readonly values: DatasetSqlBoundParameter[] = [];
  private readonly pieces: BuilderStatement[] = [];

  constructor(readonly dialect: DatasetSqlDialectRules) {}

  /** Bind one value; place the returned marker where the value belongs. */
  bind(value: unknown, type?: DatasetSqlParameterType): string {
    this.values.push(type === undefined ? { value } : { value, type });
    return this.marker('v', this.values.length - 1);
  }

  /** Embed a builder statement whose SQL carries its own positional `?` markers. */
  embed(piece: BuilderStatement): string {
    if (!this.dialect.embedsPositionalPieces) {
      throw new Error(
        `The "${this.dialect.name}" datasets dialect cannot embed positional query builder SQL; `
        + 'the query builder must render placeholders for the datasets planner.',
      );
    }
    if (piece.sql.includes(OPEN) || piece.sql.includes(CLOSE)) {
      throw new Error('Query builder SQL cannot contain datasets statement markers.');
    }
    this.pieces.push({ sql: piece.sql, parameters: [...piece.parameters] });
    return this.marker('b', this.pieces.length - 1);
  }

  /**
   * Take in another family's planned statement: its markers are re-bound in
   * this family, so its values render here in text order. This is how a
   * numbered-placeholder dialect (Postgres `$n`) composes statements: a
   * rendered statement's `$1` would collide with this family's own.
   */
  adopt(statement: PlannedStatement): string {
    const source = statement.parameters;
    if (source === this) return statement.text;
    // A value the source reads twice stays one value here.
    const rebound = new Map<string, string>();
    return statement.text.replace(MARKER, (_match, nonce: string, kind: string, position: string) => {
      if (nonce !== source.nonce) throw new Error('Statement contains a marker from another compilation.');
      const index = Number(position);
      if (kind === 'b') {
        const piece = source.pieces[index];
        if (!piece) throw new Error('Statement contains an unknown builder marker.');
        this.pieces.push(piece);
        return this.marker('b', this.pieces.length - 1);
      }
      const bound = source.values[index];
      if (!bound) throw new Error('Statement contains an unknown parameter marker.');
      const key = `${kind}:${index}`;
      const existing = rebound.get(key);
      if (existing !== undefined) return existing;
      const marker = bound.type === undefined ? this.bind(bound.value) : this.bind(bound.value, bound.type);
      rebound.set(key, marker);
      return marker;
    });
  }

  /**
   * Embed a query builder's statement.
   *
   * On positional `?` dialects the builder's own statement is embedded as one
   * block, exactly as before: `toSQLWithPlaceholders` is not called, so a
   * duck-typed builder that answers any method name keeps working. Dialects
   * that number placeholders need each value bound here, so they require the
   * builder to render through `toSQLWithPlaceholders`. A caller that already
   * compiled the builder positionally can pass that statement to reuse it.
   */
  embedBuilder(builder: EmbeddableBuilder, compiled?: BuilderStatement): string {
    if (this.dialect.embedsPositionalPieces) return this.embed(compiled ?? positionalBuilderStatement(builder));
    if (typeof builder.toSQLWithPlaceholders !== 'function') {
      throw new Error(
        `The "${this.dialect.name}" datasets dialect numbers placeholders; `
        + 'the query builder must implement toSQLWithPlaceholders.',
      );
    }
    const sql: unknown = builder.toSQLWithPlaceholders(value => this.bind(value));
    if (typeof sql !== 'string') throw new Error('Query builder toSQLWithPlaceholders must return SQL text.');
    return sql;
  }

  /** Replace every marker in text order. Fails closed on foreign or malformed markers. */
  render(text: string): RenderedStatement {
    const parameters: unknown[] = [];
    const reused = new Map<number, string>();
    const sql = text.replace(MARKER, (_match, nonce: string, kind: string, position: string) => {
      if (nonce !== this.nonce) throw new Error('Statement contains a marker from another compilation.');
      const index = Number(position);
      if (kind === 'b') {
        const piece = this.pieces[index];
        if (!piece) throw new Error('Statement contains an unknown builder marker.');
        parameters.push(...piece.parameters);
        return piece.sql;
      }
      const bound = this.values[index];
      if (!bound) throw new Error('Statement contains an unknown parameter marker.');
      const existing = this.dialect.reusesPlaceholders ? reused.get(index) : undefined;
      if (existing !== undefined) return existing;
      const placeholder = this.dialect.placeholder(parameters.length, bound);
      parameters.push(bound.value);
      reused.set(index, placeholder);
      return placeholder;
    });
    if (sql.includes(OPEN) || sql.includes(CLOSE)) {
      throw new Error('Statement contains a malformed parameter marker.');
    }
    return { sql, parameters };
  }

  private marker(kind: 'v' | 'b', index: number): string {
    return `${OPEN}${this.nonce}:${kind}:${index}${CLOSE}`;
  }
}

/** Render planner output for execution. The only exit from a {@link PlannedStatement}. */
export function renderStatement(statement: PlannedStatement): RenderedStatement {
  return statement.parameters.render(statement.text);
}
