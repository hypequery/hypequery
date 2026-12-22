import { describe, it, expect } from 'vitest';
import { generateEnvTemplate, generatePostgresEnvTemplate, appendToEnv } from './env.js';

describe('env template', () => {
  describe('generateEnvTemplate', () => {
    it('should generate env template with real credentials', () => {
      const result = generateEnvTemplate({
        host: 'http://localhost:8123',
        database: 'default',
        username: 'admin',
        password: 'secret123',
      });

      expect(result).toContain('CLICKHOUSE_URL=http://localhost:8123');
      expect(result).toContain('CLICKHOUSE_DATABASE=default');
      expect(result).toContain('CLICKHOUSE_USERNAME=admin');
      expect(result).toContain('CLICKHOUSE_PASSWORD=secret123');
      expect(result).not.toContain('Replace these placeholder');
    });

    it('should generate env template with placeholders', () => {
      const result = generateEnvTemplate({
        host: 'YOUR_CLICKHOUSE_HOST',
        database: 'YOUR_DATABASE',
        username: 'YOUR_USERNAME',
        password: 'YOUR_PASSWORD',
      });

      expect(result).toContain('CLICKHOUSE_URL=YOUR_CLICKHOUSE_HOST');
      expect(result).toContain('Replace these placeholder values');
    });

    it('should include helpful comments in placeholder mode', () => {
      const result = generateEnvTemplate({
        host: 'YOUR_CLICKHOUSE_HOST',
        database: 'YOUR_DATABASE',
        username: 'YOUR_USERNAME',
        password: 'YOUR_PASSWORD',
      });

      expect(result).toContain('# Hypequery Configuration');
      expect(result).toContain('# Replace these placeholder values with your actual ClickHouse credentials');
    });
  });

  describe('appendToEnv', () => {
    it('preserves application database settings following a ClickHouse section', () => {
      const existing = '# Hypequery Configuration\nCLICKHOUSE_URL=http://old\n\nDATABASE_URL=postgres://app/db\n';
      const next = appendToEnv(existing, '# Hypequery Configuration\nCLICKHOUSE_URL=http://new\n');
      expect(next).toContain('DATABASE_URL=postgres://app/db');
      expect(next).not.toContain('http://old');
    });

    it('keeps an application DATABASE_URL when the section writes HYPEQUERY_POSTGRES_URL', () => {
      const existing = '# Hypequery Configuration\nCLICKHOUSE_URL=http://old\n\nDATABASE_URL=postgres://app/db\n';
      const next = appendToEnv(existing, generatePostgresEnvTemplate('postgres://analytics/db', 'HYPEQUERY_POSTGRES_URL'));
      expect(next).toContain('DATABASE_URL=postgres://app/db');
      expect(next).toContain('HYPEQUERY_POSTGRES_URL=postgres://analytics/db');
    });

    it('should append to empty env file', () => {
      const result = appendToEnv('', generateEnvTemplate({
        host: 'http://localhost:8123',
        database: 'default',
        username: 'admin',
        password: 'secret',
      }));

      expect(result).toContain('CLICKHOUSE_URL=http://localhost:8123');
    });

    it('should append to existing env file', () => {
      const existing = 'EXISTING_VAR=value\nANOTHER_VAR=value2\n';
      const result = appendToEnv(existing, generateEnvTemplate({
        host: 'http://localhost:8123',
        database: 'default',
        username: 'admin',
        password: 'secret',
      }));

      expect(result).toContain('EXISTING_VAR=value');
      expect(result).toContain('CLICKHOUSE_URL=http://localhost:8123');
    });

    it('should replace existing hypequery section', () => {
      const existing = `EXISTING_VAR=value

# Hypequery Configuration
CLICKHOUSE_URL=http://old:8123
CLICKHOUSE_DATABASE=old_db
CLICKHOUSE_USERNAME=old_user
CLICKHOUSE_PASSWORD=old_pass

OTHER_VAR=value
`;

      const result = appendToEnv(existing, generateEnvTemplate({
        host: 'http://new:8123',
        database: 'new_db',
        username: 'new_user',
        password: 'new_pass',
      }));

      expect(result).toContain('CLICKHOUSE_URL=http://new:8123');
      expect(result).toContain('CLICKHOUSE_DATABASE=new_db');
      expect(result).not.toContain('old_db');
      expect(result).toContain('EXISTING_VAR=value');
      expect(result).toContain('OTHER_VAR=value');
    });

    it('should handle env file without trailing newline', () => {
      const existing = 'EXISTING_VAR=value';
      const result = appendToEnv(existing, generateEnvTemplate({
        host: 'http://localhost:8123',
        database: 'default',
        username: 'admin',
        password: 'secret',
      }));

      expect(result).toContain('EXISTING_VAR=value\n');
      expect(result).toContain('CLICKHOUSE_URL=http://localhost:8123');
    });
  });
});

describe('generatePostgresEnvTemplate', () => {
  it('writes DATABASE_URL and replaces it in an existing hypequery section', () => {
    const env = generatePostgresEnvTemplate('postgres://u:p@h/db');
    expect(env).toBe('# Hypequery Configuration\nDATABASE_URL=postgres://u:p@h/db\n');
    expect(appendToEnv(`OTHER=1\n\n${env}`, generatePostgresEnvTemplate('postgres://u:p@h/other')))
      .toBe('OTHER=1\n\n# Hypequery Configuration\nDATABASE_URL=postgres://u:p@h/other');
    expect(generatePostgresEnvTemplate('postgres://YOUR_USER@h/db')).toContain('Replace this placeholder');
  });

  it('replaces a placeholder section, its note included, when rerun with a real URL', () => {
    const placeholder = generatePostgresEnvTemplate('postgres://YOUR_USER:YOUR_PASSWORD@localhost:5432/YOUR_DATABASE');
    const result = appendToEnv(`OTHER=1\n\n${placeholder}`, generatePostgresEnvTemplate('postgres://u:p@h/db'));
    expect(result).toBe('OTHER=1\n\n# Hypequery Configuration\nDATABASE_URL=postgres://u:p@h/db');
    expect(result).not.toContain('YOUR_');
  });

  it('replaces a ClickHouse placeholder section the same way', () => {
    const placeholder = generateEnvTemplate({ url: 'YOUR_CLICKHOUSE_URL', database: 'YOUR_DATABASE', username: 'default', password: 'YOUR_PASSWORD' });
    const result = appendToEnv(placeholder, generateEnvTemplate({ url: 'http://localhost:8123', database: 'db', username: 'default', password: '' }));
    expect(result).not.toContain('YOUR_');
    expect(result.match(/CLICKHOUSE_URL=/g)).toHaveLength(1);
  });
});
