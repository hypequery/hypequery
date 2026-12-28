export interface ClientTemplateOptions {
  database?: 'clickhouse' | 'chdb' | 'postgres';
  /** On-disk chDB session directory; omit for an in-memory session. */
  chdbPath?: string;
  /**
   * Pass the generated column defaults and table engines to the builder, for
   * insert types and the missing-`FINAL` warning. Off for a project on an older `@hypequery/clickhouse`.
   */
  columnDefaults?: boolean;
}

/**
 * Generate client.ts file for ClickHouse (HTTP) or embedded chDB
 */
export function generateClientTemplate(options: ClientTemplateOptions = {}): string {
  if (options.database === 'postgres') {
    return `import pg from 'pg';
import { createPostgresQueryBuilder } from '@hypequery/postgres';

// Each query runs read-only with a statement timeout; see @hypequery/postgres.
export const pool = new pg.Pool({ connectionString: process.env.HYPEQUERY_POSTGRES_URL || process.env.POSTGRES_URL || process.env.DATABASE_URL });

export const db = createPostgresQueryBuilder({ pool });
`;
  }

  const typeArguments = options.columnDefaults ?? true
    ? 'IntrospectedSchema, IntrospectedColumnDefaults'
    : 'IntrospectedSchema';
  const schemaTypes = options.columnDefaults ?? true
    ? 'IntrospectedColumnDefaults, IntrospectedSchema'
    : 'IntrospectedSchema';

  const schemaImport = options.columnDefaults ?? true
    ? `import { tables } from './schema.js';\nimport type { ${schemaTypes} } from './schema.js';`
    : `import type { ${schemaTypes} } from './schema.js';`;
  const tablesOption = options.columnDefaults ?? true ? '\n  tables,' : '';

  if (options.database === 'chdb') {
    // JSON.stringify produces a valid JS string literal for any path
    // (quotes, backslashes) — raw interpolation would break the scaffold.
    const sessionArg = options.chdbPath ? JSON.stringify(options.chdbPath) : '';
    const safePathForComment = options.chdbPath?.replace(/[\r\n\u2028\u2029]/g, '') ?? '';
    const storageComment = options.chdbPath
      ? `// Embedded ClickHouse — data persists in ${safePathForComment}`
      : '// Embedded ClickHouse — in-memory session (data is discarded on exit).\n// Pass a directory path to new Session(...) to persist between runs.';
    return `import { createQueryBuilder } from '@hypequery/clickhouse';
import { Session } from 'chdb';
import { chdbAdapter } from 'chdb/hypequery';
${schemaImport}

${storageComment}
export const session = new Session(${sessionArg});

export const db = createQueryBuilder<${typeArguments}>({
  adapter: chdbAdapter({ session }),${tablesOption}
});
`;
  }

  return `import { createQueryBuilder } from '@hypequery/clickhouse';
${schemaImport}

export const db = createQueryBuilder<${typeArguments}>({
  url: process.env.CLICKHOUSE_URL ?? process.env.CLICKHOUSE_HOST!,
  database: process.env.CLICKHOUSE_DATABASE!,
  username: process.env.CLICKHOUSE_USERNAME!,
  password: process.env.CLICKHOUSE_PASSWORD,${tablesOption}
});
`;
}
