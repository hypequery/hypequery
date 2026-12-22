import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { access, readFile } from 'node:fs/promises';
import {
  detectDatabase,
  validateConnection,
  getTableCount,
  getTables,
} from './detect-database.js';

vi.mock('node:fs/promises');

const mockGetClickHouseClient = vi.hoisted(() => vi.fn());

vi.mock('./clickhouse-client.js', () => ({
  getClickHouseClient: mockGetClickHouseClient,
}));

const mockValidateChdb = vi.hoisted(() => vi.fn());
const mockGetChdbTables = vi.hoisted(() => vi.fn());

vi.mock('./chdb-client.js', () => ({
  validateChdb: mockValidateChdb,
  getChdbTables: mockGetChdbTables,
}));

describe('detect-database', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetClickHouseClient.mockReset();
    process.env = { ...originalEnv };
    delete process.env.CLICKHOUSE_HOST;
    delete process.env.CLICKHOUSE_URL;
    delete process.env.CLICKHOUSE_DATABASE;
    delete process.env.CLICKHOUSE_USERNAME;
    delete process.env.CLICKHOUSE_USER;
    delete process.env.CLICKHOUSE_PASSWORD;
    delete process.env.CLICKHOUSE_PASS;
    delete process.env.BIGQUERY_PROJECT_ID;
    delete process.env.GOOGLE_APPLICATION_CREDENTIALS;
    delete process.env.HYPEQUERY_POSTGRES_URL;
    delete process.env.POSTGRES_URL;
    delete process.env.DATABASE_URL;
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  describe('detectDatabase', () => {
    it('detects clickhouse from env vars', async () => {
      process.env.CLICKHOUSE_HOST = 'http://localhost:8123';
      await expect(detectDatabase()).resolves.toBe('clickhouse');
    });

    it('detects bigquery from env vars', async () => {
      process.env.BIGQUERY_PROJECT_ID = 'my-project';
      await expect(detectDatabase()).resolves.toBe('bigquery');
    });

    it('detects clickhouse from .env file', async () => {
      vi.mocked(access).mockResolvedValue(undefined);
      vi.mocked(readFile).mockResolvedValue('CLICKHOUSE_HOST=http://localhost:8123\n');

      await expect(detectDatabase()).resolves.toBe('clickhouse');
    });

    it('detects bigquery from .env file', async () => {
      vi.mocked(access).mockResolvedValue(undefined);
      vi.mocked(readFile).mockResolvedValue('BIGQUERY_PROJECT_ID=my-project\n');

      await expect(detectDatabase()).resolves.toBe('bigquery');
    });

    it('returns unknown when nothing matches', async () => {
      vi.mocked(access).mockRejectedValue(new Error('ENOENT'));
      await expect(detectDatabase()).resolves.toBe('unknown');
    });

    it('detects chdb from a project dependency when no connection config exists', async () => {
      vi.mocked(access).mockRejectedValue(new Error('ENOENT'));
      vi.mocked(readFile).mockResolvedValue(JSON.stringify({ dependencies: { chdb: '^3.2.0' } }));

      await expect(detectDatabase()).resolves.toBe('chdb');
    });

    it('prefers clickhouse env config over a chdb dependency', async () => {
      process.env.CLICKHOUSE_HOST = 'http://localhost:8123';
      vi.mocked(readFile).mockResolvedValue(JSON.stringify({ dependencies: { chdb: '^3.2.0' } }));

      await expect(detectDatabase()).resolves.toBe('clickhouse');
    });
  });

  describe('validateConnection', () => {
    it('validates clickhouse connection', async () => {
      const mockResult = { json: vi.fn().mockResolvedValue([{ '1': 1 }]) };
      mockGetClickHouseClient.mockReturnValue({
        query: vi.fn().mockResolvedValue(mockResult),
      });

      await expect(validateConnection('clickhouse')).resolves.toBe(true);
    });

    it('returns false when client throws', async () => {
      mockGetClickHouseClient.mockImplementation(() => {
        throw new Error('Connection failed');
      });

      await expect(validateConnection('clickhouse')).resolves.toBe(false);
    });

    it('returns false for unsupported databases', async () => {
      await expect(validateConnection('bigquery')).resolves.toBe(false);
      await expect(validateConnection('unknown')).resolves.toBe(false);
    });

    it('dispatches chdb validation with the session path', async () => {
      mockValidateChdb.mockResolvedValue(true);

      await expect(validateConnection('chdb', { chdbPath: './analytics.chdb' })).resolves.toBe(true);
      expect(mockValidateChdb).toHaveBeenCalledWith('./analytics.chdb');
    });
  });

  describe('getTableCount', () => {
    it('returns table count', async () => {
      const mockResult = {
        json: vi.fn().mockResolvedValue([
          { name: 'users' },
          { name: 'posts' },
        ]),
      };

      mockGetClickHouseClient.mockReturnValue({
        query: vi.fn().mockResolvedValue(mockResult),
      });

      await expect(getTableCount('clickhouse')).resolves.toBe(2);
    });

    it('rejects when the query fails', async () => {
      mockGetClickHouseClient.mockReturnValue({
        query: vi.fn().mockRejectedValue(new Error('Authentication failed')),
      });

      await expect(getTableCount('clickhouse')).rejects.toThrow('Authentication failed');
    });

    it('counts tables from the selected chdb session', async () => {
      mockGetChdbTables.mockResolvedValue(['events', 'users']);

      await expect(
        getTableCount('chdb', { chdbPath: './analytics.chdb' }),
      ).resolves.toBe(2);
      expect(mockGetChdbTables).toHaveBeenCalledWith('./analytics.chdb');
    });
  });

  describe('getTables', () => {
    it('returns table list', async () => {
      const mockResult = {
        json: vi.fn().mockResolvedValue([
          { name: 'users' },
          { name: 'posts' },
        ]),
      };

      mockGetClickHouseClient.mockReturnValue({
        query: vi.fn().mockResolvedValue(mockResult),
      });

      await expect(getTables('clickhouse')).resolves.toEqual(['users', 'posts']);
    });

    it('returns empty list when query fails', async () => {
      mockGetClickHouseClient.mockImplementation(() => {
        throw new Error('Query failed');
      });

      await expect(getTables('clickhouse')).resolves.toEqual([]);
    });

    it('returns tables from the selected chdb session', async () => {
      mockGetChdbTables.mockResolvedValue(['events']);

      await expect(
        getTables('chdb', { chdbPath: './analytics.chdb' }),
      ).resolves.toEqual(['events']);
      expect(mockGetChdbTables).toHaveBeenCalledWith('./analytics.chdb');
    });
  });
});
