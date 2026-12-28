import { exitWith } from '../utils/command-exit.js';
import { telemetryErrorCode } from '../utils/telemetry/error-code.js';
import path from 'node:path';
import ora from 'ora';
import { logger } from '../utils/logger.js';
import { findSchemaFile } from '../utils/find-files.js';
import { detectDatabase, getTableCount, type DatabaseType } from '../utils/detect-database.js';
import { describeConnectionError } from '../utils/connection-error.js';
import { ensureChdbInstalled } from '../utils/chdb-client.js';
import { getTypeGenerator } from '../generators/index.js';
import { redactConnectionUrl } from '../utils/redact-connection-url.js';
import { updateCommandTelemetry } from '../utils/telemetry/command-context.js';
import { countBucket } from '../utils/telemetry/buckets.js';
import { TypeGenerationMetrics } from '../utils/telemetry/generation-metrics.js';
import { emitResult } from '../utils/machine-output.js';
import { isCliError, outOfDateError } from '../utils/cli-error.js';
import { readGeneratedFile } from '../utils/generated-file.js';

export interface GenerateOptions {
  output?: string;
  path?: string;
  tables?: string;
  database?: DatabaseType;
  chdbPath?: string;
  commandName?: string;
  /** Compare the file with the live schema and exit 1 if they differ, without writing. */
  check?: boolean;
}

export async function generateCommand(options: GenerateOptions = {}) {
  const command = options.commandName === 'hypequery generate:types' ? 'generate:types' : 'generate';
  const metrics = new TypeGenerationMetrics();
  updateCommandTelemetry(command, { mode: options.check ? 'check' : 'write', custom_output: !!(options.output || options.path), tables_filter_used: !!options.tables, chdb_path_given: !!options.chdbPath });
  // Determine output path
  let outputPath: string;

  if (options.output) {
    outputPath = path.resolve(process.cwd(), options.output);
  } else if (options.path) {
    outputPath = path.resolve(process.cwd(), options.path, 'schema.ts');
  } else {
    // Try to find existing schema file
    const existingSchema = await findSchemaFile();
    if (existingSchema) {
      outputPath = existingSchema;
    } else {
      // Default to analytics/schema.ts
      outputPath = path.join(process.cwd(), 'analytics', 'schema.ts');
    }
  }

  const parsedTables = options.tables
    ? options.tables
        .split(',')
        .map((table) => table.trim())
        .filter(Boolean)
    : undefined;

  const requestedDbType = options.database as DatabaseType | undefined;
  const dbType = requestedDbType ?? (await detectDatabase());
  const chdbPath = dbType === 'chdb' ? options.chdbPath : undefined;
  updateCommandTelemetry(command, { database: dbType === 'clickhouse' || dbType === 'chdb' || dbType === 'postgres' || dbType === 'bigquery' ? dbType : 'unknown', chdb_path_given: !!chdbPath });

  if (dbType === 'chdb' && !requestedDbType) {
    throw new Error(
      'chDB generation must be explicit. Re-run with --database chdb and add --chdb-path <dir> for persistent storage.',
    );
  }

  logger.newline();
  logger.header(options.commandName ?? 'hypequery generate');

  const spinner = ora(`Connecting to ${dbType}...`).start();
  let activeSpinner = spinner;
  let failureMessage = dbType === 'chdb'
    ? 'Failed to start embedded chDB'
    : 'Failed to generate types';

  try {
    const generator = getTypeGenerator(dbType);

    // Surface a missing chdb install as the connection failure it is —
    // the chdb table lookup swallows errors, so without this probe the spinner
    // would report a successful connection and 0 tables before type
    // generation fails.
    if (dbType === 'chdb') {
      await ensureChdbInstalled();
    }

    // Get table count
    const tableCount = await getTableCount(dbType, { chdbPath });
    spinner.succeed(
      `Connected to ${dbType === 'clickhouse' ? 'ClickHouse' : dbType === 'chdb' ? 'embedded chDB' : dbType}`,
    );

    logger.success(
      parsedTables
        ? `Found ${tableCount} tables, applying --tables filter`
        : `Found ${tableCount} tables`,
    );

    // Generate types
    const typeSpinner = ora('Generating types...').start();
    activeSpinner = typeSpinner;
    failureMessage = 'Failed to generate types';

    let contents: string | undefined;
    const generatedTables = await generator({
      outputPath,
      ...(options.check ? { write: async (generated: string) => { contents = generated; } } : {}),
      includeTables: parsedTables,
      chdbPath,
      onColumn: () => metrics.column(),
      onUnsupportedType: type => metrics.fallback(type),
    });

    // The generator returns what it actually wrote after applying filters.
    // Requested names may contain duplicates or tables that do not exist.
    const generatedCount = generatedTables.length;
    updateCommandTelemetry(command, { ...metrics.snapshot(), table_count_bucket: countBucket(generatedCount) });
    typeSpinner.succeed(
      `Generated types for ${generatedCount} ${generatedCount === 1 ? 'table' : 'tables'}`,
    );

    const relativeOutput = path.relative(process.cwd(), outputPath);
    if (options.check) {
      const current = await readGeneratedFile(outputPath);
      const missing = current === undefined;
      const upToDate = current === contents;
      updateCommandTelemetry(command, { check_result: upToDate ? 'up_to_date' : missing ? 'missing' : 'out_of_date' });
      if (!upToDate) {
        const fix = `Run hypequery ${command} with the same options, without --check, to update the file.`;
        const problem = missing ? 'Generated types are missing' : "Generated types don't match the database schema";
        // Hints only reach --json output, so CI logs need the fix in the message too.
        throw outOfDateError(`${problem}: ${relativeOutput}. ${fix}`, [{ path: relativeOutput, missing }], fix);
      }
      logger.success(`Types are up to date: ${relativeOutput}`);
      emitResult({ status: 'up_to_date', output: outputPath, database: dbType, tables: generatedTables });
      return;
    }

    logger.success(`Updated ${relativeOutput}`);

    logger.newline();
    logger.header('Types regenerated successfully!');
    emitResult({ output: outputPath, database: dbType, tables: generatedTables });
    logger.newline();

  } catch (error) {
    if (isCliError(error)) throw error;
    updateCommandTelemetry(command, metrics.snapshot());
    activeSpinner.fail(failureMessage);
    logger.newline();

    if (error instanceof Error) {
      const message = describeConnectionError(error);
      logger.error(message);

      // Provide specific guidance based on error type
      if (message.includes('ECONNREFUSED')) {
        logger.newline();
        logger.info('This usually means:');
        logger.indent('• ClickHouse is not running');
        logger.indent('• Wrong host/port in configuration');
        logger.indent('• Firewall blocking connection');
        logger.newline();
        logger.info('Check your configuration:');
        logger.indent('CLICKHOUSE_URL=' + redactConnectionUrl(
          process.env.CLICKHOUSE_URL || process.env.CLICKHOUSE_HOST,
        ));
        logger.newline();
        logger.info('Docs: https://hypequery.com/docs/troubleshooting#connection-errors');
      } else if (message.includes('ETIMEDOUT') || message.includes('timeout')) {
        logger.newline();
        logger.info('Database connection timed out');
        logger.newline();
        logger.info('This usually means:');
        logger.indent('• Database is running but not responding');
        logger.indent('• Network latency is too high');
        logger.indent('• Firewall is dropping packets');
        logger.newline();
        logger.info('Try:');
        logger.indent('• Check if database is under heavy load');
        logger.indent('• Verify network connectivity');
        logger.indent('• Check firewall rules');
      } else if (message.toLowerCase().includes('ssl') || message.toLowerCase().includes('tls')) {
        logger.newline();
        logger.info('SSL/TLS connection error');
        logger.newline();
        logger.info('This usually means:');
        logger.indent('• SSL certificate validation failed');
        logger.indent('• Incorrect SSL configuration');
        logger.newline();
        logger.info('Try:');
        logger.indent('• Check if your connection string requires SSL');
        logger.indent('• Verify SSL certificate is valid');
        logger.indent('• Check SSL-related environment variables');
      } else if (message.toLowerCase().includes('authentication') || message.toLowerCase().includes('auth')) {
        logger.newline();
        logger.info('Authentication failed');
        logger.newline();
        logger.info('This usually means:');
        logger.indent('• Invalid username or password');
        logger.indent('• User does not have required permissions');
        logger.newline();
        logger.info('Check your configuration:');
        logger.indent('CLICKHOUSE_USERNAME=' + (process.env.CLICKHOUSE_USERNAME || 'not set'));
        logger.indent('CLICKHOUSE_PASSWORD=' + (process.env.CLICKHOUSE_PASSWORD ? '***' : 'not set'));
      }
    } else {
      logger.error(String(error));
    }

    logger.newline();
    exitWith(1, 'failure', telemetryErrorCode(error));
  }
}
