import prompts from 'prompts';
import { CliError } from './cli-error.js';
import { logger } from './logger.js';
import { isJsonOutput } from './machine-output.js';
import { isUnattended } from './input-mode.js';

/**
 * Raised when the user aborts a prompt with Ctrl+C or Esc.
 */
export class PromptCancelledError extends Error {
  constructor() {
    super('Prompt cancelled');
    this.name = 'PromptCancelledError';
  }
}

export function isPromptCancelled(error: unknown): error is PromptCancelledError {
  return error instanceof PromptCancelledError;
}

/**
 * Prompts need a person at a terminal. Without one (a pipe, a coding agent),
 * with `--json`, `--no-input` or in CI, the CLI refuses instead of waiting for
 * an answer nobody can give. `flag` names how to answer without a prompt.
 */
export function assertCanPrompt(
  stdin: { isTTY?: boolean } = process.stdin,
  flag = 'the answer as an option, or --no-interactive where the command supports it',
): void {
  if (stdin.isTTY === true && !isJsonOutput() && !isUnattended()) return;
  // Text mode prints only the message, so it carries the next action too.
  throw new CliError('INPUT_REQUIRED', 'This step needs an answer, and there is no terminal to ask in '
    + `(or --json, --no-input or CI is set). Pass ${flag}.`, {
    hint: `Pass ${flag}.`,
  });
}

/**
 * Ask a question and turn an aborted prompt into a thrown PromptCancelledError.
 *
 * `prompts` only reports cancellation through the `onCancel` callback passed as
 * its second argument — the resolved answers simply omit the cancelled key. So
 * without this wrapper Ctrl+C is indistinguishable from an unanswered question,
 * and each caller's `?? default` silently answers on the user's behalf.
 */
async function ask<T extends string = string>(
  questions: prompts.PromptObject<T> | Array<prompts.PromptObject<T>>,
  flag: string,
): Promise<prompts.Answers<T>> {
  assertCanPrompt(process.stdin, flag);
  let cancelled = false;

  const answers = await prompts(questions, {
    onCancel: () => {
      cancelled = true;
      // Returning false stops any remaining questions in the same chain.
      return false;
    },
  });

  if (cancelled) {
    throw new PromptCancelledError();
  }

  return answers;
}

/** Ask a yes/no question; false unless the person answers yes. `flag` answers it without a prompt. */
export async function promptConfirmation(message: string, flag: string): Promise<boolean> {
  const { confirmed } = await ask({ type: 'confirm', name: 'confirmed', message, initial: false }, flag);
  return confirmed === true;
}

/** Ask for a secret without echoing it. `flag` supplies it without a prompt. */
export async function promptSecret(message: string, flag: string): Promise<string> {
  const { secret } = await ask({ type: 'password', name: 'secret', message }, flag);
  return typeof secret === 'string' ? secret : '';
}

/**
 * Prompt for ClickHouse connection details
 */
export async function promptClickHouseConnection(): Promise<{
  host: string;
  database: string;
  username: string;
  password: string;
} | null> {
  const hostResponse = await ask({
    type: 'text',
    name: 'host',
    message: 'ClickHouse URL (or skip to configure later):',
    initial: process.env.CLICKHOUSE_URL ?? process.env.CLICKHOUSE_HOST ?? '',
  }, 'CLICKHOUSE_URL, CLICKHOUSE_DATABASE and CLICKHOUSE_USERNAME with --no-interactive');

  // Do not ask for credentials when the user has chosen to configure the
  // connection later.
  if (!hostResponse.host) {
    return null;
  }

  const credentials = await ask([
    {
      type: 'text',
      name: 'database',
      message: 'Database:',
      initial: process.env.CLICKHOUSE_DATABASE ?? '',
    },
    {
      type: 'text',
      name: 'username',
      message: 'Username:',
      initial: process.env.CLICKHOUSE_USERNAME ?? '',
    },
    {
      type: 'password',
      name: 'password',
      message: 'Password:',
      initial: process.env.CLICKHOUSE_PASSWORD ?? '',
    },
  ], 'CLICKHOUSE_DATABASE and CLICKHOUSE_USERNAME with --no-interactive');

  return {
    host: hostResponse.host,
    database: credentials.database ?? '',
    username: credentials.username ?? '',
    password: credentials.password ?? '',
  };
}

export type InitDatabase = 'clickhouse' | 'chdb' | 'postgres';

/** Prompt for a Postgres connection URL; empty means configure it later. */
export async function promptPostgresUrl(): Promise<string | null> {
  const response = await ask({
    type: 'password',
    name: 'url',
    message: 'Postgres URL, e.g. postgres://user:password@host:5432/db (or skip to configure later):',
  }, 'DATABASE_URL with --no-interactive');
  return response.url ? String(response.url) : null;
}

/**
 * Choose between a remote ClickHouse server, embedded chDB and Postgres.
 */
export async function promptInitDatabase(): Promise<InitDatabase> {
  const response = await ask({
    type: 'select',
    name: 'database',
    message: 'Choose your database',
    choices: [
      { title: 'ClickHouse server or Cloud', value: 'clickhouse' },
      { title: 'chDB (embedded, no server)', value: 'chdb' },
      { title: 'Postgres', value: 'postgres' },
    ],
    initial: 0,
  }, '--database clickhouse|chdb|postgres');

  return response.database ?? 'clickhouse';
}

/**
 * Prompt for embedded chDB storage: ephemeral in-memory session, or an
 * on-disk directory that persists between runs. Returns the session path,
 * or undefined for in-memory.
 */
export async function promptChdbStorage(): Promise<string | undefined> {
  const response = await ask({
    type: 'select',
    name: 'storage',
    message: 'Where should embedded chDB store data?',
    choices: [
      { title: 'In-memory (discarded on exit)', value: 'memory' },
      { title: 'Local directory (./analytics.chdb)', value: 'file' },
      { title: 'Custom path...', value: 'custom' },
    ],
    initial: 0,
  }, '--chdb-path <dir>');

  if (!response.storage || response.storage === 'memory') {
    return undefined;
  }

  if (response.storage === 'custom') {
    const customResponse = await ask({
      type: 'text',
      name: 'path',
      message: 'Enter chDB data directory:',
      initial: './analytics.chdb',
    }, '--chdb-path <dir>');
    return customResponse.path || './analytics.chdb';
  }

  return './analytics.chdb';
}

/**
 * Prompt for output directory
 */
export async function promptOutputDirectory(): Promise<string> {
  const response = await ask({
    type: 'select',
    name: 'directory',
    message: 'Where should we create your analytics files?',
    choices: [
      { title: 'analytics/ (recommended)', value: 'analytics' },
      { title: 'src/analytics/', value: 'src/analytics' },
      { title: 'Custom path...', value: 'custom' },
    ],
    initial: 0,
  }, '--path <dir>');

  if (!response.directory) {
    return 'analytics'; // Default fallback
  }

  if (response.directory === 'custom') {
    const customResponse = await ask({
      type: 'text',
      name: 'path',
      message: 'Enter custom path:',
      initial: 'analytics',
    }, '--path <dir>');

    return customResponse.path || 'analytics';
  }

  return response.directory;
}

export type InitStyle = 'queries' | 'datasets';

export async function promptInitStyle(): Promise<InitStyle> {
  const response = await ask({
    type: 'select',
    name: 'style',
    message: 'Choose your dev API style',
    choices: [
      { title: 'Query builder routes', value: 'queries' },
      { title: 'Datasets semantic API', value: 'datasets' },
    ],
    initial: 0,
  }, '--style queries|datasets');

  return response.style ?? 'queries';
}

export type InitAuthMode = 'none' | 'context';

/**
 * Choose whether generated routes include request-context auth scaffolding.
 */
export async function promptInitAuthMode(): Promise<InitAuthMode> {
  const response = await ask({
    type: 'select',
    name: 'auth',
    message: 'Choose authentication scaffolding',
    choices: [
      { title: 'None (add later)', value: 'none' },
      { title: 'Request context authentication', value: 'context' },
    ],
    initial: 0,
  }, '--auth none|context');

  return response.auth ?? 'none';
}

/**
 * Confirm scaffolding when init is run outside a Node project.
 */
export async function confirmWithoutPackageJson(directory: string): Promise<boolean> {
  const response = await ask({
    type: 'confirm',
    name: 'continue',
    message: `package.json was not found in ${directory}. Continue scaffolding here?`,
    initial: false,
  }, '--no-interactive to scaffold here anyway');

  return response.continue ?? false;
}

/**
 * Prompt for example query generation
 */
export async function promptGenerateExample(): Promise<boolean> {
  const response = await ask({
    type: 'confirm',
    name: 'generate',
    message: 'Generate an example query?',
    initial: true,
  }, '--no-example or --no-interactive');

  return response.generate ?? false;
}

/**
 * Prompt for table selection (for example query)
 */
export async function promptTableSelection(tables: string[]): Promise<string | null> {
  if (tables.length === 0) {
    return null;
  }

  // Warn if showing truncated list
  if (tables.length > 10) {
    logger.warn(`Showing first 10 of ${tables.length} tables`);
    logger.indent('You can select a different table by editing the generated file');
    logger.newline();
  }

  const choices = [
    ...tables.slice(0, 10).map(table => ({ title: table, value: table })),
    { title: 'Skip example', value: null },
  ];

  const response = await ask({
    type: 'select',
    name: 'table',
    message: 'Which table should we use for the example?',
    choices,
    initial: 0,
  }, '--no-example or --no-interactive');

  return response.table;
}

/**
 * Prompt for dataset table selection.
 */
export async function promptDatasetTableSelection(
  tables: string[],
  defaultTables: string[] = [],
): Promise<string[]> {
  if (tables.length === 0) {
    return [];
  }

  // Warn if showing truncated list
  if (tables.length > 20) {
    logger.warn(`Showing first 20 of ${tables.length} tables`);
    logger.indent('Use --tables or --all-tables for more control in larger databases');
    logger.newline();
  }

  const defaults = new Set(defaultTables);
  const response = await ask({
    type: 'multiselect',
    name: 'tables',
    message: 'Which tables should we scaffold as datasets?',
    choices: tables.slice(0, 20).map(table => ({
      title: table,
      value: table,
      selected: defaults.has(table),
    })),
    min: 0,
    instructions: false,
  }, '--tables <names> or --all-tables');

  return response.tables ?? [];
}

/**
 * Confirm overwrite of existing files
 */
export async function confirmOverwrite(files: string[]): Promise<boolean> {
  const response = await ask({
    type: 'confirm',
    name: 'overwrite',
    message: `The following files will be overwritten:\n${files.map(f => `  • ${f}`).join('\n')}\n\nContinue?`,
    initial: false,
  }, '--force');

  return response.overwrite ?? false;
}

/**
 * Retry prompt for failed operations
 */
export async function promptRetry(message: string): Promise<boolean> {
  const response = await ask({
    type: 'confirm',
    name: 'retry',
    message,
    initial: true,
  }, '--skip-connection, or fix the connection settings');

  return response.retry ?? false;
}

/**
 * Ask if user wants to continue without DB connection
 */
export async function promptContinueWithoutDb(): Promise<boolean> {
  const response = await ask({
    type: 'confirm',
    name: 'continue',
    message: 'Continue setup without database connection?',
    initial: true,
  }, '--skip-connection');

  return response.continue ?? false;
}

/**
 * Before a deploy replaces a model built in hypequery Cloud (decision 0020).
 * Defaults to no: replacing it moves the project to code.
 */
export async function confirmTakeOwnership(project: string): Promise<boolean> {
  logger.warn(`The live model of ${project} was built in hypequery Cloud.`);
  logger.info('Deploying replaces it, and the project is then managed in code: its model can no longer be edited in Cloud or from Claude.');
  logger.info('Rolling back to a Cloud version in the dashboard returns it to Cloud.');
  const { confirmed } = await ask({
    type: 'confirm',
    name: 'confirmed',
    message: 'Replace it with this code?',
    initial: false,
  }, '--take-ownership');
  return confirmed === true;
}

/**
 * Before installing `@hypequery/onboard-engine` into the project, which
 * `schema inspect` and `onboard` load at runtime. Defaults to yes: the
 * command can't run without it.
 */
export async function confirmInstallOnboardEngine(command: string): Promise<boolean> {
  const { install } = await ask({
    type: 'confirm',
    name: 'install',
    message: `Install it now (${command})?`,
    initial: true,
  }, '--no-input, after installing @hypequery/onboard-engine yourself');
  return install === true;
}
