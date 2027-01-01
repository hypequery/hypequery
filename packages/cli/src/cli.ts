import { Command } from 'commander';
import { initCommand } from './commands/init.js';
import { mcpCommand, type McpOptions } from './commands/mcp.js';
import { skillCommand, type SkillOptions } from './commands/skill.js';
import { mcpInstallCommand, type McpInstallOptions } from './commands/mcp-install.js';
import { doctorCommand } from './commands/doctor.js';
import { nextCommand } from './commands/next.js';
import { startCommand, type StartOptions } from './commands/start.js';
import { onboardCommand, schemaCommand, type OnboardOptions } from './commands/onboard.js';
import { examplesListCommand, type ExamplesListOptions } from './commands/examples.js';
import { createCommand, type CreateOptions } from './commands/create.js';
import { checkCommand, type CheckOptions } from './commands/check.js';
import { upgradeCommand, type UpgradeOptions } from './commands/upgrade.js';
import { devCommand, type DevOptions } from './commands/dev.js';
import { generateCommand, type GenerateOptions } from './commands/generate.js';
import { generateDatasetsCommand, type GenerateDatasetsOptions } from './commands/generate-datasets.js';
import { generateClientCommand, type GenerateClientOptions } from './commands/generate-client.js';
import { generateManifestCommand, type GenerateManifestOptions } from './commands/generate-manifest.js';
import { exportClientContractCommand, type ExportClientContractOptions } from './commands/export-client-contract.js';
import {
  buildDeploymentCommand,
  prepareDeploymentReleaseCommand,
  validateDeploymentCommand,
  type BuildDeploymentOptions,
  type PrepareDeploymentReleaseOptions,
} from './commands/deployment.js';
import {
  deployCommand,
  submitDeploymentCommand,
  type DeployOptions,
  type SubmitDeploymentOptions,
} from './commands/deploy.js';
import {
  deploymentStatusCommand,
  type DeploymentStatusOptions,
} from './commands/deployment-status.js';
import {
  loginCommand,
  logoutCommand,
  type LoginOptions,
} from './commands/login.js';
import {
  diffCommand,
  pullCommand,
  type LiveSourceOptions,
  type PullOptions,
} from './commands/live-source.js';
import { isPromptCancelled } from './utils/prompts.js';
import { telemetryCommand } from './commands/telemetry.js';
import { getCliVersion } from './utils/cli-version.js';
import { CommandExit } from './utils/command-exit.js';
import { CliError, cloudHttpError, isCliError } from './utils/cli-error.js';
import { DeploymentUploadError } from './utils/deployment-upload.js';
import { setUnattended } from './utils/input-mode.js';
import { EXIT_CODES, exitClassFor, exitClassForCode } from './utils/exit-codes.js';
import {
  emitDefaultResult,
  emitError,
  enableJsonOutput,
  errorEnvelope,
  isJsonOutput,
} from './utils/machine-output.js';
import { telemetryErrorCode } from './utils/telemetry/error-code.js';
import { terminalText } from './utils/terminal-text.js';
import { registerCloudOperationCommands } from './commands/cloud-operations.js';
import { cloudErrorDetailLines } from './utils/cloud-operations/cloud-error.js';

const program = new Command();

export function normalizeInitOptions(options: Record<string, unknown>) {
  return {
    ...options,
    noInteractive: options.noInteractive === true || options.interactive === false,
  };
}

program
  .name('hypequery')
  .description('Type-safe embedded analytics on ClickHouse')
  .version(getCliVersion())
  .option('--no-telemetry', 'Disable anonymous usage telemetry for this invocation')
  .option('--json', 'Print one JSON result (or error) on stdout; logs go to stderr; never prompt')
  .option('--no-input', 'Never prompt or wait for a person (also when CI is set); fail with exit code 1 naming the flag to pass');

// `--json` is read before any command runs, so its output starts clean.
program.hook('preAction', () => {
  if (program.opts().json) enableJsonOutput();
  setUnattended(program.opts().input === false);
});

program
  .command('telemetry [action]')
  .description('Show or change anonymous usage telemetry settings (status|enable|disable)')
  .action(runCommand(async (action: string | undefined) => {
    await telemetryCommand(action, { telemetry: program.opts().telemetry });
  }));

program
  .command('examples [action]')
  .description('List the runnable examples, recipes and guides in the registry (action: list)')
  .option('--kind <kind>', 'Only example, recipe or guide')
  .action(runCommand(async (action: string | undefined, options: ExamplesListOptions) => {
    if (action !== undefined && action !== 'list') {
      throw new CliError('USAGE', `Unknown action "${action}". Usage: hypequery examples list [--json] [--kind example|recipe|guide]`);
    }
    await examplesListCommand({ ...options, json: isJsonOutput() });
  }));

program
  .command('create <slug>')
  .description('Scaffold an example or recipe from the registry into ./<slug>, pinned to published versions')
  .option('-y, --yes', 'Accept defaults and never prompt')
  .option('--dir <path>', 'Target directory (default: ./<slug>)')
  .option('--no-install', 'Skip installing dependencies')
  .option('--no-seed', 'Skip copying the shared seed dataset into ./<slug>/seed')
  .option('--tag <dist-tag>', 'Dist-tag for @hypequery/* packages whose recorded version is not on npm (default: latest)')
  .action(runCommand(async (slug: string, options: CreateOptions) => {
    await createCommand(slug, options);
  }));

program
  .command('login')
  .description('Authorize this machine with Hypequery Cloud')
  .option('--cloud-url <url>', 'Cloud origin (or HYPEQUERY_CLOUD_URL)')
  .option('--environment <environment>', 'Stable deployment target (browser sign-in)')
  .option('--device', 'Sign in by approving a code in any browser (headless machines, SSH, coding agents)')
  .option('--project <slug>', 'With --device: limit the token to this Cloud project')
  .option('--capabilities <list>', 'With --device: cap the token to these capabilities (comma-separated)')
  .option('--no-wait', 'With --device: print the link and code and exit; run again after approving to finish (for coding agents)')
  .action(runCommand(async (options: LoginOptions) => {
    await loginCommand(options);
  }));

program
  .command('logout')
  .description('Revoke and remove the local Hypequery Cloud credentials')
  .action(runCommand(async () => {
    await logoutCommand();
  }));

program
  .command('pull')
  .description('Download the source snapshot from the live deployment')
  .option('-o, --output <directory>', 'New destination directory')
  .option('--project <project>', 'Target project identifier (advanced override)')
  .option('--environment <environment>', 'Target environment identifier (advanced override)')
  .option('--endpoint <url>', 'HTTPS submission endpoint; requires HYPEQUERY_API_TOKEN')
  .action(runCommand(async (options: PullOptions) => {
    await pullCommand(options);
  }));

program
  .command('diff [source]')
  .description('Compare local source with the live deployment')
  .option('--project <project>', 'Target project identifier (advanced override)')
  .option('--environment <environment>', 'Target environment identifier (advanced override)')
  .option('--endpoint <url>', 'HTTPS submission endpoint; requires HYPEQUERY_API_TOKEN')
  .action(runCommand(async (source: string | undefined, options: LiveSourceOptions) => {
    await diffCommand(source, options);
  }));

function runCommand<TArgs extends unknown[]>(
  action: (...args: TArgs) => Promise<void>,
): (...args: TArgs) => Promise<void> {
  return async (...args) => {
    try {
      await action(...args);
    } catch (error) {
      if (error instanceof CommandExit) throw settleCommandExit(error);
      // Ctrl+C at a prompt is a deliberate abort, not a failure: report it as
      // the interrupt it is instead of dumping an error and exiting 1.
      if (isPromptCancelled(error)) {
        console.log('\nCancelled.');
        throw new CommandExit(EXIT_CODES.interrupted, 'cancelled', 'prompt_cancelled');
      }
      error = relayCloudRejection(error);
      const telemetryCode = isCliError(error) ? error.telemetryCode : telemetryErrorCode(error);
      const exitClass = isCliError(error) ? error.exitClass : exitClassFor(telemetryCode, error);
      if (isJsonOutput()) emitError(errorEnvelope(error, exitClass, envelopeCode(telemetryCode)));
      // Error messages can quote ClickHouse or Cloud text: no control characters reach the terminal.
      const message = error instanceof Error ? error.message : error;
      console.error(typeof message === 'string' ? terminalText(message, { multiline: true }) : message);
      // A failure Cloud described (it names a docs page) also gets its hint,
      // docs page, request ID and fields to fix.
      if (isCliError(error) && error.docsUrl) {
        for (const line of cloudErrorDetailLines(error)) console.error(line);
      }
      throw new CommandExit(EXIT_CODES[exitClass], 'failure', telemetryCode);
    }
    if (!isJsonOutput()) return;
    // Commands that report failure through process.exitCode print their reasons
    // to stderr; stdout still gets one JSON document.
    if (process.exitCode) {
      const exitCode = Number(process.exitCode);
      emitError(errorEnvelope(
        new Error('The command failed; its reasons are on stderr.'),
        exitClassForCode(exitCode),
        'COMMAND_FAILED',
        exitCode,
      ));
      return;
    }
    emitDefaultResult();
  };
}

/** The envelope code for a failure the CLI knows only by its telemetry code. */
function envelopeCode(telemetryCode: string): string {
  return telemetryCode === 'unknown' ? 'COMMAND_FAILED' : telemetryCode.toUpperCase();
}

/**
 * A rejected Cloud upload carries Cloud's status and, when Cloud sent one, its
 * error envelope; report it the way every other Cloud failure is reported.
 */
function relayCloudRejection(error: unknown): unknown {
  if (error instanceof DeploymentUploadError && error.code === 'HQ_UPLOAD_REJECTED' && error.status !== undefined) {
    return cloudHttpError(error.status, error.message, error.cloud);
  }
  return error;
}

/**
 * Commands that end through `exitWith` (a caught failure, a `--check` miss)
 * still get the fixed exit code for their failure class, and in `--json` mode
 * stdout still gets one JSON document. Deliberate cancellations keep their code.
 */
function settleCommandExit(exit: CommandExit): CommandExit {
  if (exit.exitCode === 0) {
    if (isJsonOutput()) emitDefaultResult();
    return exit;
  }
  const code = exit.errorCode && exit.errorCode !== 'unknown' ? exit.errorCode.toUpperCase() : 'COMMAND_FAILED';
  if (exit.outcome !== 'failure') {
    if (isJsonOutput()) {
      emitError(errorEnvelope(new Error('The command was cancelled.'), 'correctable', code, exit.exitCode));
    }
    return exit;
  }
  // Only the generic exit 1 is reclassified; a command that chose another code keeps it.
  const exitClass = exit.exitCode === EXIT_CODES.correctable ? exitClassFor(exit.errorCode ?? 'unknown') : exitClassForCode(exit.exitCode);
  const settled = exit.exitCode === EXIT_CODES.correctable
    ? new CommandExit(EXIT_CODES[exitClass], exit.outcome, exit.errorCode)
    : exit;
  if (isJsonOutput()) {
    emitError(errorEnvelope(
      new Error('The command failed; its reasons are on stderr.'),
      exitClass,
      code,
      settled.exitCode,
    ));
  }
  return settled;
}

function addTypeGenerationOptions(command: Command) {
  return command
    .description('Regenerate types from ClickHouse')
    .option('-o, --output <path>', 'Output file (default: analytics/schema.ts)')
    .option('--path <path>', 'Analytics directory (derives <path>/schema.ts)')
    .option('--tables <names>', 'Only generate for specific tables (comma-separated)')
    .option('--database <type>', 'Database driver to use: clickhouse or chdb (default: auto-detect)')
    .option('--chdb-path <path>', 'Embedded chDB data directory (with --database chdb; omit for in-memory)')
    .option('--check', 'Exit with an error when the types are missing or don\'t match the database, without writing');
}

// Init command
program
  .command('init')
  .description('Initialize a new hypequery project')
  .option('--path <path>', 'Output directory (default: analytics/)')
  .option('--style <style>', 'Scaffold style: queries or datasets')
  .option('--database <type>', 'Database driver: clickhouse (default), chdb for embedded ClickHouse, or postgres')
  .option('--chdb-path <path>', 'Embedded chDB data directory (with --database chdb; omit for in-memory)')
  .option('--auth <mode>', 'Auth scaffold mode: none or context')
  .option('--all-tables', 'Generate datasets for all discovered tables when using --style datasets')
  .option('--tables <names>', 'Generate datasets for specific tables when using --style datasets (comma-separated)')
  .option('--exclude-tables <names>', 'Exclude tables from dataset generation when using --style datasets (comma-separated)')
  .option('--no-example', 'Skip example query generation')
  .option('--no-interactive', 'Non-interactive mode (use env vars)')
  .option('--force', 'Overwrite existing files')
  .option('--skip-connection', 'Skip database connectivity test')
  .action(runCommand(async (options: Record<string, unknown>) => {
    await initCommand(normalizeInitOptions(options));
  }));

// Dev command
program
  .command('dev [file]')
  .description('Start development server')
  .option('-p, --port <port>', 'Port number', (val) => parseInt(val, 10))
  .option('-h, --hostname <host>', 'Host to bind (default: localhost)')
  .option('--no-watch', 'Disable file watching')
  .option('--no-cache', 'Disable caching')
  .option('--cache <provider>', 'Cache provider (memory|redis)')
  .option('--redis-url <url>', 'Redis connection URL')
  .option('--open', 'Open browser automatically')
  .option('--cors', 'Enable CORS')
  .option('--path <path>', 'Analytics directory (loads <path>/api.ts or <path>/queries.ts)')
  .option('-q, --quiet', 'Suppress startup messages')
  .action(runCommand(async (file: string | undefined, options: DevOptions) => {
    await devCommand(file, options);
  }));

program
  .command('mcp [file]')
  .description('Serve local datasets or authorized HTTP client endpoints over MCP (stdio, or Streamable HTTP with --http)')
  .option('--path <path>', 'Analytics directory (loads <path>/api.ts or <path>/queries.ts)')
  .option('--tenant <id>', 'Trusted tenant applied to every tenant-scoped dataset')
  .option('--self-test', 'Check the entrypoint and exit without speaking MCP')
  .option('--url <url>', 'With --self-test: check a hosted MCP endpoint (key from HYPEQUERY_API_KEY)')
  .option('--client-contract-url <url>', 'Bridge authorized HTTP client endpoints to MCP (Bearer key from HYPEQUERY_API_KEY)')
  .option('--http', 'Serve over Streamable HTTP instead of stdio (callers send HYPEQUERY_MCP_KEY, or defineServe auth)')
  .option('--port <port>', 'With --http: port to listen on (default 3333)')
  .option('--host <address>', 'With --http: interface to bind (default 127.0.0.1)')
  .option('--allowed-hosts <names>', 'With --http: comma-separated Host names to answer (default: loopback)')
  .option('--allowed-origins <origins>', 'With --http: comma-separated browser origins allowed to call')
  .option('--resource <url>', 'With --http: OAuth resource URL; tokens must name it as their audience')
  .option('--authorization-servers <urls>', 'With --resource: comma-separated authorization server issuer URLs')
  .option('--required-scopes <scopes>', 'With --resource: comma-separated scopes every caller must hold')
  .action(runCommand(async (file: string | undefined, options: McpOptions) => {
    // Serving MCP owns stdout for the protocol (stdio) or runs until stopped
    // (--http), so it has no single JSON result.
    if (isJsonOutput() && !options.selfTest) {
      const serving = options.http
        ? '`hypequery mcp --http` serves until stopped'
        : '`hypequery mcp` serves MCP over stdout';
      throw new CliError('JSON_NOT_SUPPORTED', `${serving}, so it cannot also print a --json result. `
        + 'Drop --json, or add --self-test to check the entrypoint.', {
        hint: 'Drop --json, or add --self-test.',
      });
    }
    await mcpCommand(file, options);
  }));

program
  .command('mcp:install')
  .description('Add hypequery\'s MCP server to Claude Code, Cursor, Codex or Claude Desktop (local server, or --hosted)')
  .option('--agent <agents>', 'claude-code, cursor, codex, claude-desktop, a comma-separated list, or all (default: the agents found on this machine)')
  .option('--scope <scope>', 'project (default for the local server) or user (default for --hosted)')
  .option('--hosted', 'Add the hosted hypequery app connector (OAuth) instead of the local server')
  .option('--force', 'Replace a server of the same name that hypequery did not write')
  .option('--dry-run', 'Show what would change without writing')
  .option('--remove', 'Remove the server this command added')
  .option('--tenant <id>', 'Trusted tenant for tenant-scoped datasets (passed to hypequery mcp --tenant)')
  .action(runCommand(async (options: McpInstallOptions) => {
    await mcpInstallCommand(options);
  }));

program
  .command('start')
  .description('Set up hypequery for coding agents in one step: skills, MCP server, then the next step; never prompts')
  .option('--hosted', 'Add the hosted hypequery app connector instead of the local server')
  .option('--agent <agents>', 'Agents for the MCP server (default: the agents found on this machine)')
  .option('--scope <scope>', 'Scope for the MCP server: project or user')
  .option('--no-mcp', 'Leave agents\' MCP configuration alone')
  .option('--no-skills', 'Leave the agent skills alone')
  .option('--tenant <id>', 'Trusted tenant for tenant-scoped datasets (see mcp:install --tenant)')
  .option('--dry-run', 'Show what would change without writing')
  .action(runCommand(async (options: StartOptions) => {
    await startCommand(options);
  }));

program
  .command('doctor')
  .description('Check Node, the ClickHouse connection, .env, datasets, Cloud sign-in, agents\' MCP entries and skills; each problem names its fix')
  .action(runCommand(async () => {
    await doctorCommand();
  }));

program
  .command('next')
  .description('Show the one onboarding step that is due, with instructions for a coding agent')
  .action(runCommand(async () => {
    await nextCommand();
  }));

program
  .command('skill [action]')
  .description('Install hypequery agent skills for Claude Code, Cursor and Codex (install)')
  .option('--agent <agent>', 'claude, cursor, codex or all (default: all)')
  .option('--scope <scope>', 'user (default: ~/.claude/skills and ~/.agents/skills) or project')
  .option('--force', 'Replace skills that were edited or are out of date')
  .option('--check', 'Exit 1 if a skill is missing or out of date, without writing')
  .action(runCommand(async (action: string | undefined, options: SkillOptions) => {
    await skillCommand(action, options);
  }));

program
  .command('schema [action]')
  .description('Inspect the ClickHouse schema with the onboarding engine: tables, columns, engine metadata (inspect)')
  .option('--databases <names>', 'Databases beyond CLICKHOUSE_DATABASE (comma-separated)')
  .option('--tables <names>', 'Only report these tables (comma-separated)')
  .option('--samples <mode>', 'Sampled column values to include: detected (default, withholds sensitive-looking ones), none or all')
  .action(runCommand(async (action: string | undefined, options: OnboardOptions) => {
    await schemaCommand(action, options);
  }));

program
  .command('onboard [action] [source]')
  .description('Analyse ClickHouse for a semantic model (analyze), or verify a datasets file against the data (check [source])')
  .option('--databases <names>', 'Databases beyond CLICKHOUSE_DATABASE (comma-separated)')
  .option('--tables <names>', 'analyze: only these tables (comma-separated)')
  .option('--samples <mode>', 'analyze: sampled column values to include: detected (default), none or all')
  .option('--no-query-history', 'analyze: do not read system.query_log')
  .option('--join <pairs>', 'check: also measure these joins, child.column=parent.column (comma-separated)')
  .action(runCommand(async (action: string | undefined, source: string | undefined, options: OnboardOptions) => {
    await onboardCommand(action, source, options);
  }));

program
  .command('check [file]')
  .description('Plan every dataset\'s queries on the database with EXPLAIN, without running them')
  .option('--path <path>', 'Analytics directory (loads <path>/api.ts or <path>/queries.ts)')
  .option('--database <type>', 'clickhouse or postgres (detected from the environment by default)')
  .option('--tenant <id>', 'Tenant id compiled into tenant-scoped queries (only planned)')
  .action(runCommand(async (file: string | undefined, options: CheckOptions) => {
    await checkCommand(file, options);
  }));

program
  .command('upgrade [directory]')
  .description('Report uses of hypequery APIs the next major versions remove, with their replacements')
  .option('--write', 'Rewrite the uses that have a one-to-one replacement')
  .option('--check', 'Exit 1 if any deprecated use is left, without writing')
  .action(runCommand(async (directory: string | undefined, options: UpgradeOptions) => {
    await upgradeCommand(directory, options);
  }));

// Generate command
addTypeGenerationOptions(program.command('generate'))
  .action(runCommand(async (options: GenerateOptions) => {
    await generateCommand(options);
  }));

addTypeGenerationOptions(program.command('generate:types'))
  .action(runCommand(async (options: GenerateOptions) => {
    await generateCommand({ ...options, commandName: 'hypequery generate:types' });
  }));

program
  .command('generate:datasets')
  .description('Generate dataset definitions from a ClickHouse or Postgres schema')
  .option('-o, --output <path>', 'Output file (default: analytics/datasets.ts)')
  .option('--path <path>', 'Analytics directory (derives <path>/datasets.ts)')
  .option('--tables <names>', 'Only generate for specific tables (comma-separated)')
  .option('--exclude-tables <names>', 'Exclude specific tables (comma-separated)')
  .option(
    '--tenant-column <column>',
    'Set tenantKey to this column on tables that have it (requires a trusted runtime tenant scope)',
  )
  .option('--database <type>', 'Database to introspect: clickhouse or postgres (default: auto-detect)')
  .option('--force', 'Replace an existing output file when generated contents differ')
  .option('--check', 'Exit with an error when the output file is missing or out of date')
  .option('--diff', 'Print generated changes without writing them')
  .action(runCommand(async (options: GenerateDatasetsOptions) => {
    await generateDatasetsCommand(options);
  }));

program
  .command('generate:client [contract]')
  .description('Generate browser-safe TypeScript API types and routes from a client contract JSON file or the live Cloud release')
  .option('-o, --output <path>', 'Output TypeScript file (default: analytics/hypequery-client.ts)')
  .option('--check', 'Check for drift without writing')
  .option('--force', 'Replace an existing output file')
  .option('--cloud', 'Use the live Cloud release of the target from `hypequery login`')
  .option('--project <project>', 'With --cloud: target project identifier (advanced override)')
  .option('--environment <environment>', 'With --cloud: target environment identifier (advanced override)')
  .option('--endpoint <url>', 'With --cloud: HTTPS submission endpoint; requires HYPEQUERY_API_TOKEN')
  .action(runCommand(async (contract: string | undefined, options: GenerateClientOptions) => {
    await generateClientCommand(contract, options);
  }));

program
  .command('generate:manifest <api>')
  .description('Generate a static React hook manifest from a hypequery API module')
  .option('-o, --output <path>', 'Output JSON file (default: analytics/hypequery-manifest.json)')
  .action(runCommand(async (api: string, options: GenerateManifestOptions) => {
    await generateManifestCommand(api, options);
  }));

program
  .command('export:client-contract <api>')
  .description('Export the client contract of a TypeScript serve API for hypequery generate:client')
  .option('-o, --output <path>', 'Output JSON file (default: client-contract.json)')
  .option('--stdout', 'Write the canonical contract to stdout only')
  .option('--check', 'Check for drift without writing')
  .option('--force', 'Replace an existing contract file')
  .action(runCommand(async (api: string, options: ExportClientContractOptions) => {
    await exportClientContractCommand(api, options);
  }));

program
  .command('deployment:build <cloud>')
  .description('Build a verified dataset-only Cloud deployment bundle')
  .option('--bundle-output <directory>', 'Bundle directory (default: analytics/hypequery-deployment)')
  .option('--no-source', 'Exclude project source files from the deployment bundle')
  .action(runCommand(async (cloud: string, options: BuildDeploymentOptions) => {
    await buildDeploymentCommand(cloud, options);
  }));

program
  .command('deployment:validate <artifact>')
  .description('Verify a deployment bundle or validate a deployment contract JSON file')
  .action(runCommand(async (artifact: string) => {
    await validateDeploymentCommand(artifact);
  }));

program
  .command('deployment:release <bundle>')
  .description('Prepare a target-bound release from a verified deployment bundle')
  .option('--project <project>', 'Target project identifier (advanced override)')
  .option('--environment <environment>', 'Target environment identifier (advanced override)')
  .option('-o, --output <path>', 'Release JSON path (default: beside the bundle)')
  .action(runCommand(async (bundle: string, options: PrepareDeploymentReleaseOptions) => {
    await prepareDeploymentReleaseCommand(bundle, options);
  }));

program
  .command('deployment:submit <bundle>')
  .description('Submit a prebuilt deployment bundle and release')
  .requiredOption('--release <path>', 'Target-bound release JSON path')
  .option('--draft <name>', 'Save a named Cloud draft without publishing Production')
  .option(
    '--endpoint <url>',
    'HTTPS submission endpoint; requires HYPEQUERY_API_TOKEN',
  )
  .option(
    '--replace-restored',
    'Intentionally replace a restored live release',
  )
  .option(
    '--take-ownership',
    'Replace a live model built in hypequery Cloud; the project is then managed in code',
  )
  .action(runCommand(async (bundle: string, options: SubmitDeploymentOptions) => {
    await submitDeploymentCommand(bundle, options);
  }));

program
  .command('deployment:status')
  .description('Show the live release and hosted connection details for a Cloud target')
  .option('--project <project>', 'Target project identifier (advanced override)')
  .option('--environment <environment>', 'Target environment identifier (advanced override)')
  .option('--endpoint <url>', 'HTTPS submission endpoint; requires HYPEQUERY_API_TOKEN')
  .option('--mcp-config', 'Also print MCP client configuration for the hosted endpoint')
  .action(runCommand(async (options: DeploymentStatusOptions) => {
    await deploymentStatusCommand(options);
  }));

program
  .command('deploy <source>')
  .description('Build, prepare, and deploy a dataset-only Cloud publication')
  .option('--bundle-output <directory>', 'Bundle directory (default: analytics/hypequery-deployment)')
  .option('--release-output <path>', 'Release JSON path (default: beside the bundle)')
  .option('--project <project>', 'Target project identifier (advanced override)')
  .option('--environment <environment>', 'Target environment identifier (advanced override)')
  .option('--no-source', 'Exclude project source files from the deployment bundle')
  .option('--draft <name>', 'Save a named Cloud draft without publishing Production')
  .option(
    '--endpoint <url>',
    'HTTPS submission endpoint; requires HYPEQUERY_API_TOKEN',
  )
  .option(
    '--replace-restored',
    'Intentionally replace a restored live release',
  )
  .option(
    '--take-ownership',
    'Replace a live model built in hypequery Cloud; the project is then managed in code',
  )
  .option('--mcp-config', 'Also print MCP client configuration for the hosted endpoint')
  .option('--client <path>', 'Regenerate this typed client file from the new live release')
  .action(runCommand(async (source: string, options: DeployOptions) => {
    await deployCommand(source, options);
  }));

// One command per hypequery Cloud operation: `hypequery <group> <action>`.
registerCloudOperationCommands(program, runCommand);

// Help command
program
  .command('help [command]')
  .description('Show help for command')
  .action((command) => {
    if (command) {
      const cmd = program.commands.find((c) => c.name() === command);
      if (cmd) {
        cmd.help();
      } else {
        console.error(`Unknown command: ${command}`);
        throw new CommandExit(1, 'failure', 'unknown_command');
      }
    } else {
      program.help();
    }
  });

// Custom help
program.on('--help', () => {
  console.log('');
  console.log('Examples:');
  console.log('  hypequery telemetry status');
  console.log('  hypequery telemetry disable');
  console.log('  hypequery --no-telemetry init');
  console.log('  hypequery login');
  console.log('  hypequery start');
  console.log('  hypequery next --json');
  console.log('  hypequery doctor');
  console.log('  hypequery upgrade');
  console.log('  hypequery mcp:install --agent claude-code');
  console.log('  hypequery login --device');
  console.log('  hypequery login --device --no-wait');
  console.log('  hypequery logout');
  console.log('  hypequery init');
  console.log('  hypequery dev');
  console.log('  hypequery dev --port 3000');
  console.log('  hypequery generate --output analytics/schema.ts');
  console.log('  hypequery generate:types --output analytics/schema.ts');
  console.log('  hypequery generate:datasets');
  console.log('  hypequery schema inspect --json');
  console.log('  hypequery onboard analyze --json');
  console.log('  hypequery onboard check analytics/datasets.ts');
  console.log('  hypequery examples list');
  console.log('  hypequery create nextjs-dashboard -y');
  console.log('  hypequery generate:manifest analytics/api.ts --output analytics/hypequery-manifest.json');
  console.log('  hypequery export:client-contract analytics/api.ts --output client-contract.json');
  console.log('  hypequery deploy analytics/cloud.ts');
  console.log('  hypequery deploy analytics/cloud.ts --project my-project --environment production');
  console.log('  hypequery deployment:build analytics/cloud.ts');
  console.log('  hypequery deployment:validate analytics/hypequery-deployment');
  console.log('  hypequery deployment:release analytics/hypequery-deployment --project my-project --environment production');
  console.log('  hypequery deployment:submit analytics/hypequery-deployment --release analytics/hypequery-deployment.release.json');
  console.log('  hypequery projects list');
  console.log('  hypequery releases list --project shop');
  console.log('  hypequery releases rollback v12 --project shop --expected-revision <revision> --yes');
  console.log('  hypequery members invite --email ada@example.com --role member');
  console.log('');
  console.log('Cloud operations: hypequery <group> <action> for every hypequery Cloud operation; run hypequery <group> --help.');
  console.log('Destructive ones need --yes (or a confirmation at a terminal).');
  console.log('');
  console.log('Machine output (--json): one JSON result or {"error": {...}} on stdout, logs on stderr.');
  console.log('Exit codes: 0 ok, 1 correctable, 2 auth, 3 plan, 4 transient, 5 internal, 130 interrupted.');
  console.log('');
  console.log('Docs: https://hypequery.com/docs');
});

export { program };
