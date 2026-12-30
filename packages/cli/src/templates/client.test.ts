import { describe, it, expect } from 'vitest';
import { generateClientTemplate } from './client.js';

describe('generateClientTemplate', () => {
  it('defaults to the HTTP ClickHouse client driven by env vars', () => {
    const result = generateClientTemplate();

    expect(result).toContain("import { createQueryBuilder } from '@hypequery/clickhouse'");
    expect(result).toContain('process.env.CLICKHOUSE_URL');
    expect(result).not.toContain('chdbAdapter');
  });

  it.each(['clickhouse', 'chdb'] as const)('passes column defaults to the %s builder unless the library is older', (database) => {
    expect(generateClientTemplate({ database }))
      .toContain('createQueryBuilder<IntrospectedSchema, IntrospectedColumnDefaults>(');

    const older = generateClientTemplate({ database, columnDefaults: false });
    expect(older).toContain('createQueryBuilder<IntrospectedSchema>(');
    expect(older).not.toContain('IntrospectedColumnDefaults');
  });

  it.each(['clickhouse', 'chdb'] as const)('imports only types from the schema file for the %s builder', (database) => {
    const result = generateClientTemplate({ database });
    expect(result).toContain("import type { IntrospectedColumnDefaults, IntrospectedSchema } from './schema.js';");
    expect(result).not.toMatch(/import \{[^}]*\} from '\.\/schema\.js'/);
    expect(result).not.toContain('tables');
  });

  it('scaffolds the embedded chDB adapter with an on-disk session path', () => {
    const result = generateClientTemplate({ database: 'chdb', chdbPath: './analytics.chdb' });

    expect(result).toContain("import { Session } from 'chdb'");
    expect(result).toContain("import { chdbAdapter } from 'chdb/hypequery'");
    expect(result).toContain('new Session("./analytics.chdb")');
    expect(result).toContain('adapter: chdbAdapter({ session })');
    // Embedded scaffold reads nothing from the environment
    expect(result).not.toContain('process.env');
  });

  it('escapes quotes and backslashes in the session path', () => {
    const result = generateClientTemplate({ database: 'chdb', chdbPath: "./my's data\\db" });

    // JSON.stringify renders a parseable literal — raw interpolation would
    // produce a syntax error in the scaffolded file.
    expect(result).toContain(`new Session(${JSON.stringify("./my's data\\db")})`);
  });

  it('prevents session paths from breaking out of the generated comment', () => {
    const chdbPath = './data\nglobalThis.hacked = true;//\r\u2028throw new Error()\u2029';
    const result = generateClientTemplate({ database: 'chdb', chdbPath });

    expect(result).toContain(
      '// Embedded ClickHouse — data persists in ./dataglobalThis.hacked = true;//throw new Error()',
    );
    expect(result).not.toContain('\nglobalThis.hacked = true');
    expect(result).toContain(`new Session(${JSON.stringify(chdbPath)})`);
  });

  it('scaffolds an in-memory chDB session when no path is given', () => {
    const result = generateClientTemplate({ database: 'chdb' });

    expect(result).toContain('new Session()');
    expect(result).toContain('in-memory session');
  });
});

describe('generateClientTemplate (postgres)', () => {
  it('builds a Postgres query builder over a pool from DATABASE_URL', () => {
    const template = generateClientTemplate({ database: 'postgres' });
    expect(template).toContain("import { createPostgresQueryBuilder } from '@hypequery/postgres';");
    expect(template).toContain('new pg.Pool({ connectionString: process.env.HYPEQUERY_POSTGRES_URL || process.env.POSTGRES_URL || process.env.DATABASE_URL })');
    expect(template).not.toContain('@hypequery/clickhouse');
  });
});
