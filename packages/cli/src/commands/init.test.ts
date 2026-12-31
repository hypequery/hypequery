import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdir, writeFile, readFile, access } from 'node:fs/promises';
import path from 'node:path';
import * as prompts from '../utils/prompts.js';
import * as detectDb from '../utils/detect-database.js';
import * as findFiles from '../utils/find-files.js';
import { logger } from '../utils/logger.js';
import { disableJsonOutput, enableJsonOutput } from '../utils/machine-output.js';
import { mockProcessExit, ProcessExitError } from '../test-utils.js';
import { CommandLifecycle } from '../utils/telemetry/lifecycle.js';
import { TelemetryInvocation } from '../utils/telemetry/invocation.js';
import { withCommandTelemetry } from '../utils/telemetry/command-context.js';
import { CommandExit, installCommandExitFinalizer } from '../utils/command-exit.js';
import { validateTelemetryEvent } from '../utils/telemetry/validation.js';
import { common } from '../../type-tests/fixtures.js';
const assertPostgresScaffoldCompatibility = vi.fn();
const installScaffoldDependencies = vi.fn().mockResolvedValue(undefined);

vi.mock('../utils/dependency-installer.js', () => ({
  assertPostgresScaffoldCompatibility,
  installScaffoldDependencies,
  installServeDependencies: installScaffoldDependencies,
}));

// Mock all dependencies
vi.mock('node:fs/promises');
vi.mock('../utils/prompts.js');
vi.mock('../utils/detect-database.js');
vi.mock('../utils/find-files.js');
vi.mock('../utils/logger.js');
vi.mock('ora', () => ({
  default: vi.fn(() => ({
    start: vi.fn().mockReturnThis(),
    succeed: vi.fn().mockReturnThis(),
    fail: vi.fn().mockReturnThis(),
    stop: vi.fn().mockReturnThis(),
  })),
}));

const mockGenerateTypes = vi.fn().mockResolvedValue(undefined);
const mockGetTypeGenerator = vi.fn(() => mockGenerateTypes);
vi.mock('../generators/index.js', () => ({
  getTypeGenerator: mockGetTypeGenerator,
}));
const mockGenerateDatasets = vi.fn().mockResolvedValue(undefined);
const mockWithPostgresClient = vi.hoisted(() => vi.fn());
vi.mock('../generators/introspection/postgres.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../generators/introspection/postgres.js')>()),
  withPostgresClient: mockWithPostgresClient,
}));
vi.mock('../generators/dataset-generator.js', () => ({
  generateDatasets: mockGenerateDatasets,
}));
const mockEnsureChdbInstalled = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const mockChdbTypeGenerationClient = vi.hoisted(() => ({ query: vi.fn() }));
const MockChdbNotInstalledError = vi.hoisted(() => class ChdbNotInstalledError extends Error {});
vi.mock('../utils/chdb-client.js', () => ({
  ChdbNotInstalledError: MockChdbNotInstalledError,
  ensureChdbInstalled: mockEnsureChdbInstalled,
  getChdbTypeGenerationClient: vi.fn(() => mockChdbTypeGenerationClient),
  validateChdb: vi.fn(),
  getChdbTables: vi.fn(),
}));

// Import after mocks
let initCommand: any;

describe('init command - graceful failure handling', () => {
  let exitHandler: ReturnType<typeof mockProcessExit>;

  beforeEach(async () => {
    // Import after mocks are set up
    const module = await import('./init.js');
    initCommand = module.initCommand;

    exitHandler = mockProcessExit();
    vi.clearAllMocks();

    // Default mocks
    vi.mocked(mkdir).mockResolvedValue(undefined);
    vi.mocked(writeFile).mockResolvedValue(undefined);
    vi.mocked(readFile).mockResolvedValue('');
    vi.mocked(access).mockRejectedValue(new Error('File not found'));
    vi.mocked(findFiles.hasEnvFile).mockResolvedValue(false);
    vi.mocked(findFiles.hasGitignore).mockResolvedValue(false);
    mockEnsureChdbInstalled.mockResolvedValue(undefined);
  });

  afterEach(() => {
    exitHandler.restore();
  });

  describe('onboarding telemetry', () => {
    let record: ReturnType<typeof vi.fn>;
    let lifecycle: CommandLifecycle;
    let restore: () => void;

    beforeEach(async () => {
      record = vi.fn();
      vi.spyOn(TelemetryInvocation, 'create').mockResolvedValue({ common, record, flush: vi.fn().mockResolvedValue(undefined) } as unknown as TelemetryInvocation);
      lifecycle = new CommandLifecycle(['init']);
      await lifecycle.begin('init');
      restore = installCommandExitFinalizer(async () => undefined);
      vi.mocked(prompts.promptInitDatabase).mockResolvedValue('clickhouse');
      vi.mocked(prompts.promptClickHouseConnection).mockResolvedValue(null);
      vi.mocked(prompts.promptOutputDirectory).mockResolvedValue('PRIVATE_PATH');
      vi.mocked(prompts.promptInitStyle).mockResolvedValue('queries');
      vi.mocked(prompts.promptInitAuthMode).mockResolvedValue('none');
      vi.mocked(detectDb.getTableCount).mockResolvedValue(12);
      mockGenerateDatasets.mockResolvedValue({ tables: ['PRIVATE_TABLE'], warnings: [] });
      installScaffoldDependencies.mockResolvedValue(undefined);
    });

    afterEach(() => { restore(); vi.restoreAllMocks(); });

    async function run(options: Record<string, unknown> = {}) {
      let exit = new CommandExit(0, 'success');
      try { await withCommandTelemetry(lifecycle, () => initCommand(options)); }
      catch (error) { exit = error instanceof CommandExit ? error : new CommandExit(1, 'failure'); }
      await lifecycle.finish(exit);
      expect(record).toHaveBeenCalledTimes(1);
      const event = record.mock.calls[0][0];
      expect(validateTelemetryEvent(event)).toBe(true);
      expect(JSON.stringify(event)).not.toContain('PRIVATE');
      return event.properties;
    }

    it('records offline scaffolding without collecting paths or credentials', async () => {
      expect(await run()).toMatchObject({ stage_reached: 'completed', outcome: 'success', database: 'clickhouse',
        connection_result: 'skipped', interactive: true, style: 'queries', auth: 'none', example: false,
        package_json_present: true, analytics_directory_present: false, env_file: 'created', gitignore: 'created' });
    });

    it('counts an early return as cancellation', async () => {
      vi.mocked(readFile).mockRejectedValueOnce(new Error('PRIVATE_FILE'));
      vi.mocked(prompts.confirmWithoutPackageJson).mockResolvedValue(false);
      const metrics = await run();
      expect(metrics).toMatchObject({ stage_reached: 'started', outcome: 'cancelled', package_json_present: false });
      expect(metrics).not.toHaveProperty('failed_stage');
      expect(writeFile).not.toHaveBeenCalled();
    });

    it('identifies the failing connection stage and excludes connection values', async () => {
      vi.stubEnv('CLICKHOUSE_URL', 'https://PRIVATE_USER:PRIVATE_PASSWORD@PRIVATE_HOST');
      vi.stubEnv('CLICKHOUSE_DATABASE', 'PRIVATE_DATABASE');
      vi.stubEnv('CLICKHOUSE_USERNAME', 'PRIVATE_USER');
      vi.mocked(detectDb.validateConnection).mockResolvedValue(false);
      try {
        expect(await run({ noInteractive: true })).toMatchObject({ stage_reached: 'database_selected',
          failed_stage: 'connection_tested', connection_result: 'failed', outcome: 'failure', interactive: false });
      } finally { vi.unstubAllEnvs(); }
    });

    it.each([
      ['not_installed', () => new MockChdbNotInstalledError()],
      ['engine_error', () => new Error('PRIVATE_ENGINE_MESSAGE')],
    ] as const)('classifies embedded %s failures after style selection', async (reason, error) => {
      mockEnsureChdbInstalled.mockRejectedValue(error());
      expect(await run({ database: 'chdb', noInteractive: true })).toMatchObject({ stage_reached: 'style_selected',
        failed_stage: 'connection_tested', connection_result: 'failed', chdb_failure_reason: reason, database: 'chdb', outcome: 'failure' });
    });

    it('keeps one invocation when a failed connection is retried', async () => {
      vi.mocked(prompts.promptClickHouseConnection).mockResolvedValue({ host: 'PRIVATE_HOST', database: 'PRIVATE_DATABASE', username: 'PRIVATE_USER', password: 'PRIVATE_PASSWORD' });
      vi.mocked(detectDb.validateConnection).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
      vi.mocked(prompts.promptRetry).mockResolvedValueOnce(true);
      vi.mocked(prompts.promptGenerateExample).mockResolvedValue(false);
      expect(await run()).toMatchObject({ stage_reached: 'completed', connection_result: 'ok', table_count_bucket: '6-20', outcome: 'success' });
      expect(TelemetryInvocation.create).toHaveBeenCalledTimes(1);
      expect(detectDb.validateConnection).toHaveBeenCalledTimes(2);
    });

    it('offers a retry when listing tables fails after the connection check passes', async () => {
      vi.mocked(prompts.promptClickHouseConnection).mockResolvedValue({ host: 'PRIVATE_HOST', database: 'PRIVATE_DATABASE', username: 'PRIVATE_USER', password: 'PRIVATE_PASSWORD' });
      vi.mocked(detectDb.validateConnection).mockResolvedValue(true);
      vi.mocked(detectDb.getTableCount).mockRejectedValueOnce(new Error('Not enough privileges'));
      vi.mocked(prompts.promptRetry).mockResolvedValueOnce(true);
      vi.mocked(prompts.promptGenerateExample).mockResolvedValue(false);
      expect(await run()).toMatchObject({ stage_reached: 'completed', connection_result: 'ok', outcome: 'success' });
      expect(prompts.promptRetry).toHaveBeenCalledTimes(1);
      expect(detectDb.validateConnection).toHaveBeenCalledTimes(2);
    });

    it('buckets dataset counts and preserves context auth and table-selection choices', async () => {
      vi.mocked(detectDb.validateConnection).mockResolvedValue(true);
      expect(await run({ database: 'chdb', noInteractive: true, style: 'datasets', auth: 'context', tables: 'PRIVATE_TABLE' })).toMatchObject({
        stage_reached: 'completed', database: 'chdb', connection_result: 'ok', table_count_bucket: '6-20',
        datasets_generated_bucket: '1', table_selection: 'list', style: 'datasets', auth: 'context', env_file: 'skipped' });
    });

    it('omits table selection when non-interactive setup made none', async () => {
      vi.mocked(detectDb.validateConnection).mockResolvedValue(true);
      const properties = await run({ database: 'chdb', noInteractive: true, style: 'datasets' });
      expect(properties).toMatchObject({ style: 'datasets', datasets_generated_bucket: '0', outcome: 'success' });
      expect(properties).not.toHaveProperty('table_selection');
    });

    it('preserves progress when dependency installation fails after files were written', async () => {
      installScaffoldDependencies.mockRejectedValueOnce(new Error('PRIVATE_INSTALL_ERROR'));
      expect(await run()).toMatchObject({ stage_reached: 'files_written', failed_stage: 'dependencies_installed', outcome: 'failure' });
    });

    it('omits failed_stage when overwrite is declined', async () => {
      vi.mocked(access).mockResolvedValue(undefined);
      vi.mocked(prompts.confirmOverwrite).mockResolvedValue(false);
      const metrics = await run();
      expect(metrics).toMatchObject({ stage_reached: 'style_selected', analytics_directory_present: true, outcome: 'cancelled' });
      expect(metrics).not.toHaveProperty('failed_stage');
    });

    it('honors Commander’s --no-example option while recording its actual choice', async () => {
      vi.mocked(detectDb.validateConnection).mockResolvedValue(true);
      expect(await run({ database: 'chdb', example: false })).toMatchObject({ example: false });
      expect(prompts.promptGenerateExample).not.toHaveBeenCalled();
    });
  });

  describe('User cancellation scenarios', () => {
    it('stops before scaffolding when package.json is missing and the user declines', async () => {
      vi.mocked(readFile).mockRejectedValueOnce(new Error('File not found'));
      vi.mocked(prompts.confirmWithoutPackageJson).mockResolvedValue(false);

      await initCommand({});

      expect(prompts.confirmWithoutPackageJson).toHaveBeenCalledWith(process.cwd());
      expect(prompts.promptInitDatabase).not.toHaveBeenCalled();
      expect(writeFile).not.toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith(
        'Setup cancelled. Run init from your project directory.',
      );
    });

    it('propagates a prompt abort instead of scaffolding with defaults', async () => {
      // Ctrl+C must reach the CLI entrypoint, which turns it into a clean
      // "Cancelled." exit. If init swallowed it, the remaining prompts would
      // fall back to their defaults and write a project the user abandoned.
      const { PromptCancelledError } = await vi.importActual<typeof prompts>(
        '../utils/prompts.js',
      );
      vi.mocked(prompts.promptInitDatabase).mockRejectedValue(new PromptCancelledError());

      await expect(initCommand({})).rejects.toBeInstanceOf(PromptCancelledError);

      expect(prompts.promptClickHouseConnection).not.toHaveBeenCalled();
      expect(prompts.promptOutputDirectory).not.toHaveBeenCalled();
      expect(writeFile).not.toHaveBeenCalled();
      expect(mkdir).not.toHaveBeenCalled();
    });

    it('continues scaffolding when package.json is missing and the user confirms', async () => {
      vi.mocked(readFile).mockRejectedValueOnce(new Error('File not found'));
      vi.mocked(prompts.confirmWithoutPackageJson).mockResolvedValue(true);
      vi.mocked(prompts.promptInitDatabase).mockResolvedValue('clickhouse');
      vi.mocked(prompts.promptClickHouseConnection).mockResolvedValue(null);
      vi.mocked(prompts.promptOutputDirectory).mockResolvedValue('analytics');
      vi.mocked(prompts.promptInitStyle).mockResolvedValue('queries');
      vi.mocked(prompts.promptInitAuthMode).mockResolvedValue('none');

      await initCommand({});

      expect(prompts.confirmWithoutPackageJson).toHaveBeenCalledWith(process.cwd());
      expect(prompts.promptInitDatabase).toHaveBeenCalled();
      expect(writeFile).toHaveBeenCalledWith(
        expect.stringContaining('analytics/queries.ts'),
        expect.any(String),
      );
    });

    it('should continue when user skips connection details', async () => {
      vi.mocked(prompts.promptClickHouseConnection).mockResolvedValue(null);
      vi.mocked(prompts.promptOutputDirectory).mockResolvedValue('analytics');

      await initCommand({});

      // Should create placeholder files
      expect(writeFile).toHaveBeenCalledWith(
        expect.stringContaining('.env'),
        expect.stringContaining('YOUR_CLICKHOUSE_URL')
      );
      expect(writeFile).toHaveBeenCalledWith(
        expect.stringContaining('schema.ts'),
        expect.stringContaining('Run \'npx hypequery generate\'')
      );
      expect(logger.info).toHaveBeenCalledWith('Skipping database connection for now.');
    });

    it('should use default directory when user cancels path selection', async () => {
      vi.mocked(prompts.promptClickHouseConnection).mockResolvedValue(null);
      vi.mocked(prompts.promptOutputDirectory).mockResolvedValue('analytics');

      await initCommand({});

      expect(mkdir).toHaveBeenCalledWith(
        expect.stringContaining('analytics'),
        { recursive: true }
      );
    });
  });

  describe('Connection failure scenarios', () => {
    it.skip('should handle failed connection with retry', async () => {
      // Skipping this test due to recursion causing memory issues
      // The retry flow is validated manually
    });

    it('should continue without DB when user declines retry but accepts continue', async () => {
      vi.mocked(prompts.promptClickHouseConnection).mockResolvedValue({
        host: 'http://localhost:8123',
        database: 'default',
        username: 'default',
        password: 'wrong',
      });
      vi.mocked(detectDb.validateConnection).mockResolvedValue(false);
      vi.mocked(prompts.promptRetry).mockResolvedValue(false);
      vi.mocked(prompts.promptContinueWithoutDb).mockResolvedValue(true);
      vi.mocked(prompts.promptOutputDirectory).mockResolvedValue('analytics');

      await initCommand({});

      expect(prompts.promptContinueWithoutDb).toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith('Continuing without database connection.');
      expect(writeFile).toHaveBeenCalledWith(
        expect.stringContaining('.env'),
        expect.stringContaining('YOUR_CLICKHOUSE_URL')
      );
    });

    it('should exit when user declines both retry and continue', async () => {
      vi.mocked(prompts.promptClickHouseConnection).mockResolvedValue({
        host: 'http://localhost:8123',
        database: 'default',
        username: 'default',
        password: 'wrong',
      });
      vi.mocked(detectDb.validateConnection).mockResolvedValue(false);
      vi.mocked(prompts.promptRetry).mockResolvedValue(false);
      vi.mocked(prompts.promptContinueWithoutDb).mockResolvedValue(false);

      try {
        await initCommand({});
      } catch (error) {
        expect(error).toBeInstanceOf(ProcessExitError);
      }

      expect(exitHandler.exitMock).toHaveBeenCalledWith(0);
      expect(logger.info).toHaveBeenCalledWith('Setup cancelled');
    });
  });

  describe('skipConnection option', () => {
    it('bypasses connection test when requested', async () => {
      vi.mocked(prompts.promptClickHouseConnection).mockResolvedValue({
        host: 'http://localhost:8123',
        database: 'default',
        username: 'default',
        password: 'secret',
      });
      vi.mocked(prompts.promptOutputDirectory).mockResolvedValue('analytics');

      await initCommand({ skipConnection: true });

      expect(detectDb.validateConnection).not.toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith('Skipping database connection test (requested).');
    });
  });

  describe('Successful connection scenarios', () => {
    it('should generate real types when connection succeeds', async () => {
      vi.mocked(prompts.promptClickHouseConnection).mockResolvedValue({
        host: 'http://localhost:8123',
        database: 'default',
        username: 'default',
        password: 'correct',
      });
      vi.mocked(detectDb.validateConnection).mockResolvedValue(true);
      vi.mocked(detectDb.getTableCount).mockResolvedValue(47);
      vi.mocked(prompts.promptOutputDirectory).mockResolvedValue('analytics');
      vi.mocked(prompts.promptGenerateExample).mockResolvedValue(false);

      await initCommand({});

      expect(mockGenerateTypes).toHaveBeenCalled();
      expect(writeFile).toHaveBeenCalledWith(
        expect.stringContaining('.env'),
        expect.not.stringContaining('YOUR_CLICKHOUSE_URL')
      );
    });

    it('should generate example query when user selects table', async () => {
      vi.mocked(prompts.promptClickHouseConnection).mockResolvedValue({
        host: 'http://localhost:8123',
        database: 'default',
        username: 'default',
        password: 'correct',
      });
      vi.mocked(detectDb.validateConnection).mockResolvedValue(true);
      vi.mocked(detectDb.getTableCount).mockResolvedValue(47);
      vi.mocked(detectDb.getTables).mockResolvedValue(['orders', 'users', 'events']);
      vi.mocked(prompts.promptOutputDirectory).mockResolvedValue('analytics');
      vi.mocked(prompts.promptGenerateExample).mockResolvedValue(true);
      vi.mocked(prompts.promptTableSelection).mockResolvedValue('orders');

      await initCommand({});

      expect(writeFile).toHaveBeenCalledWith(
        expect.stringContaining('queries.ts'),
        expect.stringContaining('orders')
      );
    });
  });

  describe('File handling', () => {
    it('should append to existing .env file', async () => {
      vi.mocked(prompts.promptClickHouseConnection).mockResolvedValue({
        host: 'http://localhost:8123',
        database: 'default',
        username: 'default',
        password: 'correct',
      });
      vi.mocked(detectDb.validateConnection).mockResolvedValue(true);
      vi.mocked(detectDb.getTableCount).mockResolvedValue(47);
      vi.mocked(prompts.promptOutputDirectory).mockResolvedValue('analytics');
      vi.mocked(findFiles.hasEnvFile).mockResolvedValue(true);
      vi.mocked(readFile).mockResolvedValue('EXISTING_VAR=value\n');

      await initCommand({});

      expect(readFile).toHaveBeenCalled();
      expect(writeFile).toHaveBeenCalledWith(
        expect.stringContaining('.env'),
        expect.stringContaining('EXISTING_VAR')
      );
    });

    it('should prompt for overwrite when files exist', async () => {
      vi.mocked(prompts.promptClickHouseConnection).mockResolvedValue({
        host: 'http://localhost:8123',
        database: 'default',
        username: 'default',
        password: 'correct',
      });
      vi.mocked(detectDb.validateConnection).mockResolvedValue(true);
      vi.mocked(detectDb.getTableCount).mockResolvedValue(47);
      vi.mocked(prompts.promptOutputDirectory).mockResolvedValue('analytics');
      vi.mocked(access).mockResolvedValue(undefined); // Files exist
      vi.mocked(prompts.confirmOverwrite).mockResolvedValue(true);

      await initCommand({});

      expect(prompts.confirmOverwrite).toHaveBeenCalled();
    });

    it('should skip setup when user declines overwrite', async () => {
      vi.mocked(prompts.promptClickHouseConnection).mockResolvedValue({
        host: 'http://localhost:8123',
        database: 'default',
        username: 'default',
        password: 'correct',
      });
      vi.mocked(detectDb.validateConnection).mockResolvedValue(true);
      vi.mocked(detectDb.getTableCount).mockResolvedValue(47);
      vi.mocked(prompts.promptOutputDirectory).mockResolvedValue('analytics');
      vi.mocked(access).mockResolvedValue(undefined); // Files exist
      vi.mocked(prompts.confirmOverwrite).mockResolvedValue(false);

      try {
        await initCommand({});
      } catch (error) {
        expect(error).toBeInstanceOf(ProcessExitError);
      }

      expect(logger.info).toHaveBeenCalledWith('Setup cancelled');
      expect(exitHandler.exitMock).toHaveBeenCalledWith(0);
    });
  });

  describe('Non-interactive mode', () => {
    it('should use environment variables in non-interactive mode', async () => {
      process.env.CLICKHOUSE_URL = 'http://test:8123';
      delete process.env.CLICKHOUSE_HOST;
      process.env.CLICKHOUSE_DATABASE = 'test_db';
      process.env.CLICKHOUSE_USERNAME = 'test_user';
      process.env.CLICKHOUSE_PASSWORD = 'test_pass';

      vi.mocked(detectDb.validateConnection).mockResolvedValue(true);
      vi.mocked(detectDb.getTableCount).mockResolvedValue(10);

      await initCommand({
        noInteractive: true,
        path: 'analytics',
      });

      expect(prompts.promptClickHouseConnection).not.toHaveBeenCalled();
      expect(writeFile).toHaveBeenCalledWith(
        expect.stringContaining('.env'),
        expect.stringContaining('http://test:8123')
      );
    });

    it('does not enter prompt code paths when noInteractive is enabled', async () => {
      process.env.CLICKHOUSE_URL = 'http://test:8123';
      delete process.env.CLICKHOUSE_HOST;
      process.env.CLICKHOUSE_DATABASE = 'test_db';
      process.env.CLICKHOUSE_USERNAME = 'test_user';
      process.env.CLICKHOUSE_PASSWORD = 'test_pass';

      vi.mocked(detectDb.validateConnection).mockResolvedValue(true);
      vi.mocked(detectDb.getTableCount).mockResolvedValue(10);

      await initCommand({
        noInteractive: true,
        force: true,
        path: 'analytics',
      });

      expect(prompts.confirmWithoutPackageJson).not.toHaveBeenCalled();
      expect(prompts.promptInitDatabase).not.toHaveBeenCalled();
      expect(prompts.promptOutputDirectory).not.toHaveBeenCalled();
      expect(prompts.promptInitAuthMode).not.toHaveBeenCalled();
      expect(prompts.promptGenerateExample).not.toHaveBeenCalled();
      expect(prompts.promptTableSelection).not.toHaveBeenCalled();
      expect(prompts.confirmOverwrite).not.toHaveBeenCalled();
      expect(prompts.promptRetry).not.toHaveBeenCalled();
      expect(prompts.promptContinueWithoutDb).not.toHaveBeenCalled();
    });

    it('fails without retry prompts when non-interactive connection validation fails', async () => {
      process.env.CLICKHOUSE_URL = 'http://test:8123';
      delete process.env.CLICKHOUSE_HOST;
      process.env.CLICKHOUSE_DATABASE = 'test_db';
      process.env.CLICKHOUSE_USERNAME = 'test_user';
      process.env.CLICKHOUSE_PASSWORD = 'test_pass';

      vi.mocked(detectDb.validateConnection).mockResolvedValue(false);

      await expect(initCommand({
        noInteractive: true,
        force: true,
        path: 'analytics',
      })).rejects.toThrow('Failed to connect to ClickHouse in non-interactive mode.');

      expect(prompts.promptRetry).not.toHaveBeenCalled();
      expect(prompts.promptContinueWithoutDb).not.toHaveBeenCalled();
    });
  });

  describe('Dependency installation', () => {
    it('installs serve dependencies when setup completes', async () => {
      vi.mocked(prompts.promptClickHouseConnection).mockResolvedValue({
        host: 'http://localhost:8123',
        database: 'default',
        username: 'default',
        password: 'secret',
      });
      vi.mocked(detectDb.validateConnection).mockResolvedValue(true);
      vi.mocked(detectDb.getTableCount).mockResolvedValue(5);
      vi.mocked(prompts.promptOutputDirectory).mockResolvedValue('analytics');
      vi.mocked(prompts.promptGenerateExample).mockResolvedValue(false);

      await initCommand({});

      expect(installScaffoldDependencies).toHaveBeenCalled();
    });
  });

  describe('Style scaffolds', () => {
    it('prompts for a database driver before connection details', async () => {
      vi.mocked(prompts.promptInitDatabase).mockResolvedValue('chdb');
      vi.mocked(prompts.promptChdbStorage).mockResolvedValue(undefined);
      vi.mocked(prompts.promptOutputDirectory).mockResolvedValue('analytics');
      vi.mocked(prompts.promptInitStyle).mockResolvedValue('queries');
      vi.mocked(prompts.promptInitAuthMode).mockResolvedValue('none');
      vi.mocked(detectDb.validateConnection).mockResolvedValue(true);
      vi.mocked(detectDb.getTableCount).mockResolvedValue(0);
      vi.mocked(detectDb.getTables).mockResolvedValue([]);

      await initCommand({});

      expect(prompts.promptInitDatabase).toHaveBeenCalled();
      expect(prompts.promptClickHouseConnection).not.toHaveBeenCalled();
      expect(prompts.promptChdbStorage).toHaveBeenCalled();
      expect(installScaffoldDependencies).toHaveBeenCalledWith('queries', 'chdb');
    });

    it('prompts for style in interactive mode and defaults to query files', async () => {
      vi.mocked(prompts.promptClickHouseConnection).mockResolvedValue(null);
      vi.mocked(prompts.promptOutputDirectory).mockResolvedValue('analytics');
      vi.mocked(prompts.promptInitStyle).mockResolvedValue('queries');

      await initCommand({});

      expect(prompts.promptOutputDirectory).toHaveBeenCalled();
      expect(prompts.promptInitStyle).toHaveBeenCalled();
      expect(writeFile).toHaveBeenCalledWith(
        expect.stringContaining('analytics/queries.ts'),
        expect.stringContaining('initServe'),
      );
    });

    it('prompts for authentication scaffolding in interactive mode', async () => {
      vi.mocked(prompts.promptInitDatabase).mockResolvedValue('clickhouse');
      vi.mocked(prompts.promptClickHouseConnection).mockResolvedValue(null);
      vi.mocked(prompts.promptOutputDirectory).mockResolvedValue('analytics');
      vi.mocked(prompts.promptInitStyle).mockResolvedValue('queries');
      vi.mocked(prompts.promptInitAuthMode).mockResolvedValue('context');

      await initCommand({});

      expect(prompts.promptInitAuthMode).toHaveBeenCalled();
      expect(writeFile).toHaveBeenCalledWith(
        expect.stringContaining('analytics/queries.ts'),
        expect.stringContaining('fromContext'),
      );
    });

    it('creates datasets scaffold under a custom path without generating all tables by default', async () => {
      process.env.CLICKHOUSE_URL = 'http://test:8123';
      delete process.env.CLICKHOUSE_HOST;
      process.env.CLICKHOUSE_DATABASE = 'test_db';
      process.env.CLICKHOUSE_USERNAME = 'test_user';
      process.env.CLICKHOUSE_PASSWORD = 'test_pass';

      vi.mocked(detectDb.validateConnection).mockResolvedValue(true);
      vi.mocked(detectDb.getTableCount).mockResolvedValue(10);

      await initCommand({
        noInteractive: true,
        force: true,
        style: 'datasets',
        path: 'custom',
      });

      expect(mockGenerateTypes).toHaveBeenCalledWith(
        expect.objectContaining({ outputPath: expect.stringContaining('custom/schema.ts') }),
      );
      expect(mockGenerateDatasets).not.toHaveBeenCalled();
      expect(writeFile).toHaveBeenCalledWith(
        expect.stringContaining('custom/datasets.ts'),
        expect.stringContaining('exampleEvents'),
      );
      expect(writeFile).toHaveBeenCalledWith(
        expect.stringContaining('custom/client.ts'),
        expect.any(String),
      );
      expect(writeFile).toHaveBeenCalledWith(
        expect.stringContaining('custom/api.ts'),
        expect.stringContaining('createAPI'),
      );
      expect(writeFile).toHaveBeenCalledWith(
        expect.stringContaining('custom/cloud.ts'),
        expect.stringContaining('publishToCloud'),
      );
      expect(writeFile).not.toHaveBeenCalledWith(
        expect.stringContaining('custom/queries.ts'),
        expect.any(String),
      );
      expect(installScaffoldDependencies).toHaveBeenCalledWith('datasets', 'clickhouse');
    });

    it('generates selected datasets from explicit tables in non-interactive mode', async () => {
      process.env.CLICKHOUSE_URL = 'http://test:8123';
      delete process.env.CLICKHOUSE_HOST;
      process.env.CLICKHOUSE_DATABASE = 'test_db';
      process.env.CLICKHOUSE_USERNAME = 'test_user';
      process.env.CLICKHOUSE_PASSWORD = 'test_pass';

      vi.mocked(detectDb.validateConnection).mockResolvedValue(true);
      vi.mocked(detectDb.getTableCount).mockResolvedValue(10);

      await initCommand({
        noInteractive: true,
        force: true,
        style: 'datasets',
        path: 'custom',
        tables: 'orders, customers',
        excludeTables: 'customers_archive',
      });

      expect(mockGenerateDatasets).toHaveBeenCalledWith(
        expect.objectContaining({
          outputPath: expect.stringContaining('custom/datasets.ts'),
          includeTables: ['orders', 'customers'],
          excludeTables: ['customers_archive'],
        }),
      );
    });

    it('generates all datasets only when allTables is explicit', async () => {
      process.env.CLICKHOUSE_URL = 'http://test:8123';
      delete process.env.CLICKHOUSE_HOST;
      process.env.CLICKHOUSE_DATABASE = 'test_db';
      process.env.CLICKHOUSE_USERNAME = 'test_user';
      process.env.CLICKHOUSE_PASSWORD = 'test_pass';

      vi.mocked(detectDb.validateConnection).mockResolvedValue(true);
      vi.mocked(detectDb.getTableCount).mockResolvedValue(10);

      await initCommand({
        noInteractive: true,
        force: true,
        style: 'datasets',
        path: 'custom',
        allTables: true,
      });

      expect(mockGenerateDatasets).toHaveBeenCalledWith(
        expect.objectContaining({
          outputPath: expect.stringContaining('custom/datasets.ts'),
          includeTables: undefined,
        }),
      );
    });

    it('prompts for dataset tables in interactive datasets mode', async () => {
      vi.mocked(prompts.promptClickHouseConnection).mockResolvedValue({
        host: 'http://localhost:8123',
        database: 'default',
        username: 'default',
        password: 'correct',
      });
      vi.mocked(detectDb.validateConnection).mockResolvedValue(true);
      vi.mocked(detectDb.getTableCount).mockResolvedValue(3);
      vi.mocked(detectDb.getTables).mockResolvedValue(['orders', 'customers', 'events']);
      vi.mocked(prompts.promptOutputDirectory).mockResolvedValue('analytics');
      vi.mocked(prompts.promptGenerateExample).mockResolvedValue(true);
      vi.mocked(prompts.promptTableSelection).mockResolvedValue('orders');
      vi.mocked(prompts.promptInitStyle).mockResolvedValue('datasets');
      vi.mocked(prompts.promptDatasetTableSelection).mockResolvedValue(['orders', 'customers']);

      await initCommand({});

      expect(prompts.promptDatasetTableSelection).toHaveBeenCalledWith(
        ['orders', 'customers', 'events'],
        ['orders'],
      );
      expect(mockGenerateDatasets).toHaveBeenCalledWith(
        expect.objectContaining({
          includeTables: ['orders', 'customers'],
        }),
      );
    });

    it('creates query scaffold under a custom path', async () => {
      process.env.CLICKHOUSE_URL = 'http://test:8123';
      delete process.env.CLICKHOUSE_HOST;
      process.env.CLICKHOUSE_DATABASE = 'test_db';
      process.env.CLICKHOUSE_USERNAME = 'test_user';
      process.env.CLICKHOUSE_PASSWORD = 'test_pass';

      vi.mocked(detectDb.validateConnection).mockResolvedValue(true);
      vi.mocked(detectDb.getTableCount).mockResolvedValue(10);

      await initCommand({
        noInteractive: true,
        force: true,
        style: 'queries',
        path: 'custom',
      });

      expect(writeFile).toHaveBeenCalledWith(
        expect.stringContaining('custom/client.ts'),
        expect.any(String),
      );
      expect(writeFile).toHaveBeenCalledWith(
        expect.stringContaining('custom/queries.ts'),
        expect.stringContaining('initServe'),
      );
      expect(writeFile).not.toHaveBeenCalledWith(
        expect.stringContaining('custom/api.ts'),
        expect.any(String),
      );
      expect(installScaffoldDependencies).toHaveBeenCalledWith('queries', 'clickhouse');
    });

    it.each([
      ['next', "'./client'", "'./datasets'"],
      ['hono', "'./client.js'", "'./datasets.js'"],
    ])('writes relative imports a project using %s can resolve', async (dependency, client, datasets) => {
      process.env.CLICKHOUSE_URL = 'http://test:8123';
      const manifest = path.join(process.cwd(), 'package.json');
      vi.mocked(access).mockImplementation(async (file) => {
        if (file !== manifest) throw new Error('File not found');
      });
      vi.mocked(readFile).mockImplementation(async (file) => (
        file === manifest ? JSON.stringify({ dependencies: { [dependency]: '1.0.0' } }) : ''
      ));

      await initCommand({ noInteractive: true, skipConnection: true, style: 'datasets', path: 'custom' });

      const written = (name: string) => vi.mocked(writeFile).mock.calls
        .find(([file]) => String(file).endsWith(`custom/${name}`))?.[1];
      expect(written('api.ts')).toContain(`from ${client};`);
      expect(written('api.ts')).toContain(`from ${datasets};`);
      expect(written('cloud.ts')).toContain(`from ${datasets};`);
    });
  });

  describe('Embedded chDB scaffold (--database chdb)', () => {
    beforeEach(() => {
      vi.mocked(detectDb.validateConnection).mockResolvedValue(true);
      vi.mocked(detectDb.getTableCount).mockResolvedValue(0);
      vi.mocked(detectDb.getTables).mockResolvedValue([]);
    });

    it('scaffolds onto the embedded engine without connection prompts or .env', async () => {
      await initCommand({ database: 'chdb', chdbPath: './analytics.chdb', noInteractive: true });

      // Never asks for ClickHouse credentials
      expect(prompts.promptClickHouseConnection).not.toHaveBeenCalled();

      // Installs the embedded engine with the scaffold packages (up-front and at step 13)
      expect(installScaffoldDependencies).toHaveBeenCalledWith('queries', 'chdb');

      // client.ts runs on the adapter, bound to the requested session path
      const clientWrite = vi.mocked(writeFile).mock.calls.find(
        ([file]) => typeof file === 'string' && file.endsWith('client.ts'),
      );
      expect(clientWrite?.[1]).toContain('chdbAdapter({ session })');
      expect(clientWrite?.[1]).toContain('new Session("./analytics.chdb")');

      // No .env is written — there are no credentials to persist
      const envWrite = vi.mocked(writeFile).mock.calls.find(
        ([file]) => typeof file === 'string' && file.endsWith('.env'),
      );
      expect(envWrite).toBeUndefined();

      const gitignoreWrite = vi.mocked(writeFile).mock.calls.find(
        ([file]) => typeof file === 'string' && file.endsWith('.gitignore'),
      );
      expect(gitignoreWrite?.[1]).toContain('/analytics.chdb/');

      // Types come from the embedded generator
      expect(mockGetTypeGenerator).toHaveBeenCalledWith('chdb');
      expect(detectDb.validateConnection).toHaveBeenCalledWith('chdb', { chdbPath: './analytics.chdb' });
    });

    it('does not add an external chDB directory to the project gitignore', async () => {
      const externalPath = path.resolve(process.cwd(), '..', 'external.chdb');

      await initCommand({ database: 'chdb', chdbPath: externalPath, noInteractive: true });

      const gitignoreWrite = vi.mocked(writeFile).mock.calls.find(
        ([file]) => typeof file === 'string' && file.endsWith('.gitignore'),
      );
      expect(gitignoreWrite?.[1]).not.toContain('external.chdb');
    });

    it('prompts for storage interactively and scaffolds in-memory by default', async () => {
      vi.mocked(prompts.promptChdbStorage).mockResolvedValue(undefined);
      vi.mocked(prompts.promptOutputDirectory).mockResolvedValue('analytics');
      vi.mocked(prompts.promptInitStyle).mockResolvedValue('queries');
      vi.mocked(prompts.promptGenerateExample).mockResolvedValue(false);

      await initCommand({ database: 'chdb' });

      expect(prompts.promptInitDatabase).not.toHaveBeenCalled();
      expect(prompts.promptChdbStorage).toHaveBeenCalled();
      const clientWrite = vi.mocked(writeFile).mock.calls.find(
        ([file]) => typeof file === 'string' && file.endsWith('client.ts'),
      );
      expect(clientWrite?.[1]).toContain('new Session()');
      expect(logger.indent).toHaveBeenCalledWith(
        expect.stringContaining('In-memory chDB is process-local'),
      );
      expect(logger.indent).not.toHaveBeenCalledWith(
        expect.stringContaining('Refresh types after creating tables'),
      );
    });

    it('does not report a skipped connection test as a missing installation', async () => {
      await initCommand({
        database: 'chdb',
        chdbPath: './analytics.chdb',
        noInteractive: true,
        skipConnection: true,
      });

      expect(mockEnsureChdbInstalled).not.toHaveBeenCalled();
      expect(logger.indent).toHaveBeenCalledWith(
        '1. Verify the embedded engine and create your tables',
      );
      expect(logger.indent).not.toHaveBeenCalledWith(
        expect.stringContaining('Install the embedded engine'),
      );
    });

    it('fails fast in non-interactive mode when the engine cannot run', async () => {
      vi.mocked(detectDb.validateConnection).mockResolvedValue(false);

      await expect(
        initCommand({ database: 'chdb', noInteractive: true }),
      ).rejects.toThrow(/Resolve the engine error shown above/);
    });

    it('classifies an installed chDB load failure as an engine error', async () => {
      mockEnsureChdbInstalled.mockRejectedValue(new Error('native binding failed to load'));

      await expect(
        initCommand({ database: 'chdb', noInteractive: true }),
      ).rejects.toThrow(/Resolve the engine error shown above/);

      expect(logger.error).toHaveBeenCalledWith('native binding failed to load');
      expect(detectDb.validateConnection).not.toHaveBeenCalled();
    });

    it('keeps the install guidance for an absent chDB package', async () => {
      mockEnsureChdbInstalled.mockRejectedValue(new MockChdbNotInstalledError());

      await expect(
        initCommand({ database: 'chdb', noInteractive: true }),
      ).rejects.toThrow(/Install the chdb package/);
    });

    it('uses the embedded client when generating dataset scaffolds', async () => {
      await initCommand({
        database: 'chdb',
        chdbPath: './analytics.chdb',
        style: 'datasets',
        allTables: true,
        noInteractive: true,
      });

      expect(mockGenerateDatasets).toHaveBeenCalledWith(
        expect.objectContaining({ client: mockChdbTypeGenerationClient }),
      );
    });

    it('does not install dependencies when overwrite confirmation is declined', async () => {
      vi.mocked(access).mockResolvedValue(undefined);
      vi.mocked(prompts.confirmOverwrite).mockResolvedValue(false);

      await expect(initCommand({ database: 'chdb' })).rejects.toBeInstanceOf(ProcessExitError);

      expect(installScaffoldDependencies).not.toHaveBeenCalled();
      expect(mockEnsureChdbInstalled).not.toHaveBeenCalled();
    });

    it('rejects unsupported database values', async () => {
      await expect(initCommand({ database: 'mysql' })).rejects.toThrow(/Unsupported database/);
    });
  });

  describe('Postgres scaffold (--database postgres)', () => {
    const URL = 'postgres://user:secret@db.example:5432/app';
    const written = (name: string) => vi.mocked(writeFile).mock.calls
      .find(([file]) => String(file).endsWith(name))?.[1] as string | undefined;

    beforeEach(() => {
      vi.stubEnv('HYPEQUERY_POSTGRES_URL', '');
      vi.stubEnv('POSTGRES_URL', '');
      vi.stubEnv('DATABASE_URL', URL);
      vi.mocked(detectDb.validateConnection).mockResolvedValue(true);
      vi.mocked(detectDb.getTableCount).mockResolvedValue(3);
      mockGenerateDatasets.mockResolvedValue({ tables: ['orders'], warnings: [] });
      mockWithPostgresClient.mockImplementation(async (_url: string, work: (client: unknown) => unknown) => work({}));
    });

    afterEach(() => { vi.unstubAllEnvs(); });

    it('checks existing peer versions before writing any files', async () => {
      assertPostgresScaffoldCompatibility.mockRejectedValueOnce(new Error('Upgrade @hypequery/datasets'));
      await expect(initCommand({ database: 'postgres', noInteractive: true })).rejects.toThrow(/Upgrade/);
      expect(writeFile).not.toHaveBeenCalled();
      expect(installScaffoldDependencies).not.toHaveBeenCalled();
    });

    it('scaffolds datasets on a Postgres client from DATABASE_URL', async () => {
      await initCommand({ database: 'postgres', allTables: true, noInteractive: true });

      expect(detectDb.validateConnection).toHaveBeenCalledWith('postgres');
      expect(written('client.ts')).toContain("createPostgresQueryBuilder({ pool })");
      expect(written('.env')).toContain(`DATABASE_URL=${URL}`);
      expect(written('schema.ts')).toBeUndefined();
      expect(written('api.ts')).toContain('queryBuilder: db');
      expect(mockWithPostgresClient).toHaveBeenCalledWith(URL, expect.any(Function));
      expect(mockGenerateDatasets).toHaveBeenCalledWith(expect.objectContaining({ introspector: expect.anything() }));
      expect(installScaffoldDependencies).toHaveBeenCalledWith('datasets', 'postgres');
    });

    it('reports the Postgres connection test in its machine-readable result', async () => {
      const out: string[] = [];
      enableJsonOutput(text => { out.push(text); });
      try {
        await initCommand({ database: 'postgres', allTables: true, noInteractive: true });
      } finally {
        disableJsonOutput();
      }
      expect(JSON.parse(out.join(''))).toMatchObject({ database: 'postgres', connection: 'ok', datasetsGenerated: true });
    });

    it('says when the database is a primary, and stays quiet on a replica', async () => {
      vi.mocked(detectDb.isPostgresPrimary).mockResolvedValueOnce(true);
      await initCommand({ database: 'postgres', allTables: true, noInteractive: true });
      expect(vi.mocked(logger.info).mock.calls.flat().join('\n')).toMatch(/primary database/);

      vi.mocked(logger.info).mockClear();
      vi.mocked(detectDb.isPostgresPrimary).mockResolvedValueOnce(false);
      await initCommand({ database: 'postgres', allTables: true, noInteractive: true });
      expect(vi.mocked(logger.info).mock.calls.flat().join('\n')).not.toMatch(/primary database/);
    });

    it('requires a Postgres URL in non-interactive mode', async () => {
      vi.stubEnv('DATABASE_URL', 'mysql://not-postgres');
      await expect(initCommand({ database: 'postgres', noInteractive: true })).rejects.toThrow(/Missing DATABASE_URL/);
    });

    it('refuses the ClickHouse-only queries scaffold', async () => {
      await expect(
        initCommand({ database: 'postgres', style: 'queries', noInteractive: true }),
      ).rejects.toThrow(/--style datasets/);
    });

    it('writes a placeholder when the connection is skipped', async () => {
      await initCommand({ database: 'postgres', skipConnection: true, noInteractive: true });

      expect(detectDb.validateConnection).not.toHaveBeenCalled();
      expect(mockGenerateDatasets).not.toHaveBeenCalled();
      expect(written('datasets.ts')).toBeDefined();
    });
  });
});
