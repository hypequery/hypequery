import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as findFiles from '../utils/find-files.js';
import * as detectDb from '../utils/detect-database.js';
import { mockProcessExit, ProcessExitError } from '../test-utils.js';
import ora from 'ora';
import { common } from '../../type-tests/fixtures.js';
import { validateTelemetryEvent } from '../utils/telemetry/validation.js';

vi.mock('../utils/find-files.js');
vi.mock('../utils/detect-database.js');
const mockLogger = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warn: vi.fn(),
  info: vi.fn(),
  reload: vi.fn(),
  header: vi.fn(),
  newline: vi.fn(),
  indent: vi.fn(),
  box: vi.fn(),
  table: vi.fn(),
  raw: vi.fn(),
}));
vi.mock('../utils/logger.js', () => ({
  logger: mockLogger,
}));
const logger = mockLogger;
vi.mock('ora');

const mockGenerateTypes = vi.fn();
const mockGetTypeGenerator = vi.fn(() => mockGenerateTypes);
vi.mock('../generators/index.js', () => ({
  getTypeGenerator: mockGetTypeGenerator,
}));

const mockEnsureChdbInstalled = vi.hoisted(() => vi.fn());
vi.mock('../utils/chdb-client.js', () => ({
  ensureChdbInstalled: mockEnsureChdbInstalled,
}));

let generateCommand: typeof import('./generate.js')['generateCommand'];

describe('generate command', () => {
  let exitHandler: ReturnType<typeof mockProcessExit>;
  let mockSpinner: any;

  it.each(['generate', 'generate:types'] as const)('records %s alias, actual filtered counts, and safe unsupported families', async command => {
    const { TelemetryInvocation } = await import('../utils/telemetry/invocation.js');
    const { CommandLifecycle } = await import('../utils/telemetry/lifecycle.js');
    const { withCommandTelemetry } = await import('../utils/telemetry/command-context.js');
    const { CommandExit } = await import('../utils/command-exit.js');
    const record = vi.fn();
    const spy = vi.spyOn(TelemetryInvocation, 'create').mockResolvedValue({ common, record, flush: vi.fn() } as unknown as InstanceType<typeof TelemetryInvocation>);
    try {
      const lifecycle = new CommandLifecycle([command]);
      await lifecycle.begin(command);
      mockGenerateTypes.mockImplementationOnce(async options => {
        options.onColumn(); options.onColumn();
        options.onUnsupportedType('Variant(PRIVATE_TYPE)');
        return ['PRIVATE_TABLE'];
      });
      await withCommandTelemetry(lifecycle, () => generateCommand({ commandName: `hypequery ${command}`, database: 'chdb', chdbPath: 'PRIVATE_PATH', tables: 'PRIVATE_TABLE,PRIVATE_MISSING', output: 'PRIVATE_OUTPUT' }));
      await lifecycle.finish(new CommandExit(0, 'success'));
      const event = record.mock.calls[0][0];
      expect(event.properties).toMatchObject({ command, database: 'chdb', custom_output: true, chdb_path_given: true, tables_filter_used: true, mode: 'write',
        table_count_bucket: '1', column_count_bucket: '2-5', unsupported_type_count_bucket: '1', unsupported_type_families: ['Variant'] });
      expect(validateTelemetryEvent(event)).toBe(true);
      expect(JSON.stringify(event)).not.toContain('PRIVATE');
    } finally { spy.mockRestore(); }
  });

  beforeEach(async () => {
    vi.resetModules();
    ({ generateCommand } = await import('./generate.js'));

    exitHandler = mockProcessExit();
    vi.clearAllMocks();

    mockSpinner = {
      start: vi.fn().mockReturnThis(),
      succeed: vi.fn().mockReturnThis(),
      fail: vi.fn().mockReturnThis(),
      stop: vi.fn().mockReturnThis(),
    };
    vi.mocked(ora).mockReturnValue(mockSpinner);

    vi.mocked(findFiles.findSchemaFile).mockResolvedValue(null);
    vi.mocked(detectDb.getTableCount).mockResolvedValue(10);
    vi.mocked(detectDb.detectDatabase).mockResolvedValue('clickhouse');
    mockGenerateTypes.mockResolvedValue(
      Array.from({ length: 10 }, (_, index) => `table_${index + 1}`),
    );

    process.env.CLICKHOUSE_HOST = 'localhost';
  });

  afterEach(() => {
    exitHandler.restore();
    delete process.env.CLICKHOUSE_HOST;
    delete process.env.CLICKHOUSE_URL;
  });

  describe('--check', () => {
    let directory: string;
    const generated = 'generated types\n';

    beforeEach(async () => {
      directory = await mkdtemp(path.join(os.tmpdir(), 'hq-generate-check-'));
      mockGenerateTypes.mockImplementation(async options => {
        await options.write(generated);
        return ['users'];
      });
    });
    afterEach(() => rm(directory, { recursive: true, force: true }));

    it('passes when the file matches the database', async () => {
      const output = path.join(directory, 'schema.ts');
      await writeFile(output, generated);

      await generateCommand({ output, check: true });

      expect(logger.success).toHaveBeenCalledWith(expect.stringContaining('Types are up to date'));
      expect(logger.success).not.toHaveBeenCalledWith(expect.stringContaining('Updated'));
    });

    it('fails without changing a file that differs', async () => {
      const output = path.join(directory, 'schema.ts');
      await writeFile(output, 'old types\n');

      await expect(generateCommand({ output, check: true })).rejects.toMatchObject({
        code: 'OUT_OF_DATE',
        category: 'stale_contract',
        telemetryCode: 'output_out_of_date',
        issues: [{ message: 'out of date' }],
      });
      expect(await readFile(output, 'utf8')).toBe('old types\n');
    });

    it('fails without creating a missing file', async () => {
      const output = path.join(directory, 'schema.ts');

      await expect(generateCommand({ output, check: true, commandName: 'hypequery generate:types' })).rejects.toMatchObject({
        code: 'OUT_OF_DATE',
        telemetryCode: 'output_missing',
        message: expect.stringContaining('Run hypequery generate:types'),
        hint: expect.stringContaining('Run hypequery generate:types'),
      });
      await expect(readFile(output, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it('reports a connection failure as one, not as out-of-date types', async () => {
      mockGenerateTypes.mockRejectedValue(new Error('connect ECONNREFUSED'));

      await expect(generateCommand({ output: path.join(directory, 'schema.ts'), check: true }))
        .rejects.toThrow(ProcessExitError);
      expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('ECONNREFUSED'));
    });
  });

  describe('Happy path', () => {
    it('generates types with default output path', async () => {
      await generateCommand({});

      expect(logger.header).toHaveBeenCalledWith('hypequery generate');
      expect(detectDb.getTableCount).toHaveBeenCalledWith('clickhouse', { chdbPath: undefined });
      expect(mockSpinner.succeed).toHaveBeenCalledWith('Connected to ClickHouse');
      expect(logger.success).toHaveBeenCalledWith('Found 10 tables');
      expect(mockGenerateTypes).toHaveBeenCalledWith(
        expect.objectContaining({ outputPath: expect.stringContaining('analytics/schema.ts') })
      );
      expect(logger.header).toHaveBeenCalledWith('Types regenerated successfully!');
    });

    it('uses an explicit command name for generate:types alias output', async () => {
      await generateCommand({ commandName: 'hypequery generate:types' });

      expect(logger.header).toHaveBeenCalledWith('hypequery generate:types');
    });

    it('uses custom output path when provided', async () => {
      await generateCommand({ output: 'custom/schema.ts' });

      expect(mockGenerateTypes).toHaveBeenCalledWith(
        expect.objectContaining({ outputPath: expect.stringContaining('custom/schema.ts') })
      );
      expect(logger.success).toHaveBeenCalledWith(expect.stringContaining('custom/schema.ts'));
    });

    it('derives schema output from path when provided', async () => {
      await generateCommand({ path: 'custom' });

      expect(mockGenerateTypes).toHaveBeenCalledWith(
        expect.objectContaining({ outputPath: expect.stringContaining('custom/schema.ts') })
      );
    });

    it('uses existing schema file when found', async () => {
      vi.mocked(findFiles.findSchemaFile).mockResolvedValue('/app/src/schema.ts');

      await generateCommand({});

      expect(mockGenerateTypes).toHaveBeenCalledWith(
        expect.objectContaining({ outputPath: '/app/src/schema.ts' })
      );
    });

    it('passes include tables when provided', async () => {
      await generateCommand({ tables: 'users, posts' });

      expect(mockGenerateTypes).toHaveBeenCalledWith(
        expect.objectContaining({ includeTables: ['users', 'posts'] })
      );
    });

    it('auto-detects database type', async () => {
      await generateCommand({});

      expect(detectDb.detectDatabase).toHaveBeenCalled();
      expect(mockGetTypeGenerator).toHaveBeenCalledWith('clickhouse');
    });

    it('displays correct table count', async () => {
      vi.mocked(detectDb.getTableCount).mockResolvedValue(25);
      mockGenerateTypes.mockResolvedValue(
        Array.from({ length: 25 }, (_, index) => `table_${index + 1}`),
      );

      await generateCommand({});

      expect(logger.success).toHaveBeenCalledWith('Found 25 tables');
      expect(mockSpinner.succeed).toHaveBeenCalledWith('Generated types for 25 tables');
    });

    it('handles zero tables', async () => {
      vi.mocked(detectDb.getTableCount).mockResolvedValue(0);
      mockGenerateTypes.mockResolvedValue([]);

      await generateCommand({});

      expect(logger.success).toHaveBeenCalledWith('Found 0 tables');
      expect(mockSpinner.succeed).toHaveBeenCalledWith('Generated types for 0 tables');
    });

    it('reports the filtered count when --tables is used', async () => {
      vi.mocked(detectDb.getTableCount).mockResolvedValue(79);
      mockGenerateTypes.mockResolvedValue(['ontime']);

      await generateCommand({ tables: 'ontime' });

      // Previously both lines said 79, so a correct filter looked broken.
      expect(logger.success).toHaveBeenCalledWith('Found 79 tables, applying --tables filter');
      expect(mockSpinner.succeed).toHaveBeenCalledWith('Generated types for 1 table');
    });

    it('pluralises the generated-table count', async () => {
      vi.mocked(detectDb.getTableCount).mockResolvedValue(79);
      mockGenerateTypes.mockResolvedValue(['ontime', 'trips']);

      await generateCommand({ tables: 'ontime,trips' });

      expect(mockSpinner.succeed).toHaveBeenCalledWith('Generated types for 2 tables');
    });

    it('reports only tables actually generated for duplicate or missing names', async () => {
      vi.mocked(detectDb.getTableCount).mockResolvedValue(79);
      mockGenerateTypes.mockResolvedValue(['ontime']);

      await generateCommand({ tables: 'ontime,ontime,missing' });

      expect(mockGenerateTypes).toHaveBeenCalledWith(
        expect.objectContaining({ includeTables: ['ontime', 'ontime', 'missing'] }),
      );
      expect(logger.success).toHaveBeenCalledWith('Found 79 tables, applying --tables filter');
      expect(mockSpinner.succeed).toHaveBeenCalledWith('Generated types for 1 table');
    });
  });

  describe('Error paths', () => {
    it('handles database connection refused', async () => {
      const error = new Error('connect ECONNREFUSED 127.0.0.1:9000');
      vi.mocked(detectDb.getTableCount).mockRejectedValue(error);

      await expect(generateCommand({})).rejects.toBeInstanceOf(ProcessExitError);

      expect(mockSpinner.fail).toHaveBeenCalledWith('Failed to generate types');
      expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('ECONNREFUSED'));
      expect(logger.info).toHaveBeenCalledWith('This usually means:');
      expect(logger.indent).toHaveBeenCalledWith('• ClickHouse is not running');
    });

    it('explains a refused connection reported as an empty AggregateError', async () => {
      const error = Object.assign(
        new AggregateError([new Error('connect ECONNREFUSED 127.0.0.1:9')], ''),
        { code: 'ECONNREFUSED' },
      );
      vi.mocked(detectDb.getTableCount).mockRejectedValue(error);

      await expect(generateCommand({})).rejects.toBeInstanceOf(ProcessExitError);

      expect(mockSpinner.succeed).not.toHaveBeenCalledWith('Connected to ClickHouse');
      expect(logger.error).toHaveBeenCalledWith('connect ECONNREFUSED 127.0.0.1:9');
      expect(logger.indent).toHaveBeenCalledWith('• ClickHouse is not running');
    });

    it('redacts credentials from connection diagnostics', async () => {
      process.env.CLICKHOUSE_URL = 'https://admin:secret@clickhouse.example.com:8443/analytics?token=secret';
      vi.mocked(detectDb.getTableCount).mockRejectedValue(new Error('connect ECONNREFUSED'));

      await expect(generateCommand({})).rejects.toBeInstanceOf(ProcessExitError);

      expect(logger.indent).toHaveBeenCalledWith(
        'CLICKHOUSE_URL=https://clickhouse.example.com:8443/analytics',
      );
      expect(logger.indent).not.toHaveBeenCalledWith(expect.stringContaining('secret'));
    });

    it('handles table generation errors', async () => {
      mockGenerateTypes.mockRejectedValue(new Error('Failed to write file'));

      await expect(generateCommand({})).rejects.toBeInstanceOf(ProcessExitError);

      expect(mockSpinner.fail).toHaveBeenCalledWith('Failed to generate types');
      expect(logger.error).toHaveBeenCalledWith('Failed to write file');
    });

    it('handles write permission errors', async () => {
      mockGenerateTypes.mockRejectedValue(new Error('EACCES: permission denied'));

      await expect(generateCommand({})).rejects.toBeInstanceOf(ProcessExitError);

      expect(logger.error).toHaveBeenCalledWith('EACCES: permission denied');
    });

    it('shows documentation link for connection errors', async () => {
      const error = new Error('connect ECONNREFUSED');
      vi.mocked(detectDb.getTableCount).mockRejectedValue(error);

      await expect(generateCommand({})).rejects.toBeInstanceOf(ProcessExitError);

      expect(logger.info).toHaveBeenCalledWith(
        'Docs: https://hypequery.com/docs/troubleshooting#connection-errors'
      );
    });

    it('handles connection timeouts', async () => {
      const error = new Error('Connection timeout');
      vi.mocked(detectDb.getTableCount).mockRejectedValue(error);

      await expect(generateCommand({})).rejects.toBeInstanceOf(ProcessExitError);

      expect(logger.error).toHaveBeenCalledWith('Connection timeout');
    });

    it('handles authentication errors', async () => {
      const error = new Error('Authentication failed: invalid credentials');
      vi.mocked(detectDb.getTableCount).mockRejectedValue(error);

      await expect(generateCommand({})).rejects.toBeInstanceOf(ProcessExitError);

      expect(logger.error).toHaveBeenCalledWith('Authentication failed: invalid credentials');
    });

    it('handles non-Error thrown values', async () => {
      // @ts-expect-error testing non-error rejection
      vi.mocked(detectDb.getTableCount).mockRejectedValue('string error');

      await expect(generateCommand({})).rejects.toBeInstanceOf(ProcessExitError);

      expect(logger.error).toHaveBeenCalledWith('string error');
    });

    it('handles unsupported databases', async () => {
      mockGetTypeGenerator.mockImplementationOnce(() => {
        throw new Error('unsupported');
      });

      vi.mocked(detectDb.detectDatabase).mockResolvedValue('bigquery');

      await expect(generateCommand({})).rejects.toBeInstanceOf(ProcessExitError);
      expect(logger.error).toHaveBeenCalledWith('unsupported');
    });
  });

  describe('Edge cases', () => {
    it('handles absolute output path', async () => {
      await generateCommand({ output: '/absolute/path/schema.ts' });

      expect(mockGenerateTypes).toHaveBeenCalledWith(
        expect.objectContaining({ outputPath: expect.stringContaining('/absolute/path/schema.ts') })
      );
    });

    it('handles relative output path', async () => {
      await generateCommand({ output: '../schema.ts' });

      expect(mockGenerateTypes).toHaveBeenCalledWith(
        expect.objectContaining({ outputPath: expect.stringContaining('schema.ts') })
      );
    });

    it('handles nested output path', async () => {
      await generateCommand({ output: 'deep/path/schema.ts' });

      expect(mockGenerateTypes).toHaveBeenCalledWith(
        expect.objectContaining({ outputPath: expect.stringContaining('deep/path/schema.ts') })
      );
    });

    it('prefers custom output over existing schema', async () => {
      vi.mocked(findFiles.findSchemaFile).mockResolvedValue('/existing/schema.ts');

      await generateCommand({ output: 'custom.ts' });

      expect(mockGenerateTypes).toHaveBeenCalledWith(
        expect.objectContaining({ outputPath: expect.stringContaining('custom.ts') })
      );
    });

    it('prefers output over path', async () => {
      await generateCommand({ output: 'explicit.ts', path: 'custom' });

      expect(mockGenerateTypes).toHaveBeenCalledWith(
        expect.objectContaining({ outputPath: expect.stringContaining('explicit.ts') })
      );
    });
  });

  describe('Embedded chDB driver', () => {
    it('generates against the embedded session, passing the session path through', async () => {
      mockEnsureChdbInstalled.mockResolvedValue(undefined);

      await generateCommand({ database: 'chdb', chdbPath: './analytics.chdb' });

      expect(mockEnsureChdbInstalled).toHaveBeenCalled();
      expect(detectDb.getTableCount).toHaveBeenCalledWith('chdb', { chdbPath: './analytics.chdb' });
      expect(mockGetTypeGenerator).toHaveBeenCalledWith('chdb');
      expect(mockGenerateTypes).toHaveBeenCalledWith(
        expect.objectContaining({ chdbPath: './analytics.chdb' }),
      );
    });

    it('fails the connection step (not a fake success) when chdb is missing', async () => {
      mockEnsureChdbInstalled.mockRejectedValue(
        new Error('The embedded driver needs the `chdb` package.'),
      );

      await expect(generateCommand({ database: 'chdb' })).rejects.toThrow(ProcessExitError);

      // The install error must surface as the connection failure — the
      // spinner must not report a successful connection with 0 tables first.
      expect(mockSpinner.fail).toHaveBeenCalledWith('Failed to start embedded chDB');
      expect(mockSpinner.succeed).not.toHaveBeenCalled();
      expect(detectDb.getTableCount).not.toHaveBeenCalled();
      expect(logger.error).toHaveBeenCalledWith(
        expect.stringContaining('chdb'),
      );
    });

    it('reports a type-generation failure after connecting to chdb', async () => {
      mockEnsureChdbInstalled.mockResolvedValue(undefined);
      mockGenerateTypes.mockRejectedValue(new Error('Failed to inspect schema'));

      await expect(generateCommand({ database: 'chdb' })).rejects.toThrow(ProcessExitError);

      expect(mockSpinner.succeed).toHaveBeenCalledWith('Connected to embedded chDB');
      expect(mockSpinner.fail).toHaveBeenCalledWith('Failed to generate types');
      expect(mockSpinner.fail).not.toHaveBeenCalledWith('Failed to start embedded chDB');
    });

    it('requires an explicit driver when a chdb dependency is auto-detected', async () => {
      vi.mocked(detectDb.detectDatabase).mockResolvedValue('chdb');

      await expect(generateCommand({})).rejects.toThrow(/chDB generation must be explicit/);

      expect(mockGetTypeGenerator).not.toHaveBeenCalled();
      expect(detectDb.getTableCount).not.toHaveBeenCalled();
    });
  });
});
