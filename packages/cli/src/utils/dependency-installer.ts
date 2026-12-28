import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import semver from 'semver';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { childProcessStdio } from './machine-output.js';
import { fileURLToPath } from 'node:url';
import { logger } from './logger.js';

const ZOD_SCAFFOLD_VERSION = '^4.6.6';
// chdb/hypequery (the embedded adapter subpath) ships from chdb 3.2.0.
const CHDB_SCAFFOLD_VERSION = '^3.2.0';
const STABLE_SCAFFOLD_PACKAGES = ['@hypequery/clickhouse', '@hypequery/serve', `zod@${ZOD_SCAFFOLD_VERSION}`] as const;
type ScaffoldStyle = 'queries' | 'datasets';
type ScaffoldDatabase = 'clickhouse' | 'chdb' | 'postgres';
const CLI_PACKAGE_PATH = fileURLToPath(new URL('../../package.json', import.meta.url));

type PackageManager = 'pnpm' | 'yarn' | 'npm' | 'bun';

type PackageJson = {
  name?: string;
  version?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  packageManager?: string;
  /** Set on canary builds only, by scripts/release/pack-canary.mjs. */
  canaryVersions?: Record<string, string>;
};

const MANUAL_COMMANDS: Record<PackageManager, string> = {
  pnpm: 'pnpm add',
  yarn: 'yarn add',
  npm: 'npm install',
  bun: 'bun add',
};


function getDependencyVersion(pkg: PackageJson, name: string): string | undefined {
  return pkg.dependencies?.[name] ?? pkg.devDependencies?.[name];
}

function packageNameFromSpecifier(specifier: string): string {
  if (!specifier.startsWith('@')) {
    const atIndex = specifier.lastIndexOf('@');
    return atIndex > 0 ? specifier.slice(0, atIndex) : specifier;
  }

  const separatorIndex = specifier.indexOf('@', specifier.indexOf('/') + 1);
  return separatorIndex === -1 ? specifier : specifier.slice(0, separatorIndex);
}

async function readProjectPackageJson(directory = process.cwd()): Promise<PackageJson | null> {
  try {
    const file = await readFile(path.join(directory, 'package.json'), 'utf8');
    return JSON.parse(file) as PackageJson;
  } catch {
    return null;
  }
}

async function readCliPackageJson(): Promise<PackageJson | null> {
  try {
    const file = await readFile(CLI_PACKAGE_PATH, 'utf8');
    return JSON.parse(file) as PackageJson;
  } catch {
    return null;
  }
}

function detectPackageManager(pkgJson: PackageJson | null, cwd = process.cwd()): PackageManager {
  const userAgent = process.env.npm_config_user_agent ?? '';
  if (userAgent.includes('pnpm')) return 'pnpm';
  if (userAgent.includes('yarn')) return 'yarn';
  if (userAgent.includes('bun')) return 'bun';

  const declared = pkgJson?.packageManager ?? '';
  if (declared.startsWith('pnpm')) return 'pnpm';
  if (declared.startsWith('yarn')) return 'yarn';
  if (declared.startsWith('bun')) return 'bun';

  if (existsSync(path.join(cwd, 'pnpm-lock.yaml'))) return 'pnpm';
  if (existsSync(path.join(cwd, 'yarn.lock'))) return 'yarn';
  if (existsSync(path.join(cwd, 'bun.lockb'))) return 'bun';

  return 'npm';
}

export function isCanaryVersion(version: string | undefined): boolean {
  return version?.includes('canary') === true;
}

/**
 * Canary builds pin every hypequery package to a `0.0.0-canary-*` version, which
 * sorts below every published semver range. Any third-party peer range on a
 * hypequery package is therefore unsatisfiable — `chdb` declares
 * `peerOptional @hypequery/clickhouse@">=2.1.2"` — and npm aborts the whole
 * install with ERESOLVE, leaving the scaffold without its dependencies.
 *
 * Only npm needs this: pnpm (strict-peer-dependencies defaults to false), yarn
 * and bun all install through peer conflicts rather than failing. Stable
 * installs keep strict peer checking on every manager.
 */
function getPeerRelaxFlags(manager: PackageManager, canary: boolean): string[] {
  return canary && manager === 'npm' ? ['--legacy-peer-deps'] : [];
}

function getInstallArgs(manager: PackageManager, packages: string[], canary = false) {
  const relaxFlags = getPeerRelaxFlags(manager, canary);

  switch (manager) {
    case 'pnpm':
      return ['add', ...relaxFlags, ...packages];
    case 'yarn':
      return ['add', ...relaxFlags, ...packages];
    case 'bun':
      return ['add', ...relaxFlags, ...packages];
    case 'npm':
    default:
      return ['install', ...relaxFlags, ...packages];
  }
}

function formatManualCommand(manager: PackageManager, packages: string[], canary = false) {
  return [MANUAL_COMMANDS[manager], ...getPeerRelaxFlags(manager, canary), ...packages].join(' ');
}

// Stable init preserves existing dependencies. Reject incompatible pins before
// writing the project. Canary init replaces them with a matching snapshot.
export async function assertPostgresScaffoldCompatibility(): Promise<void> {
  const [project, cli] = await Promise.all([readProjectPackageJson(), readCliPackageJson()]);
  if (!project || isCanaryVersion(cli?.version)) return;

  for (const [name, minimum] of Object.entries({
    '@hypequery/datasets': '0.38.0',
    '@hypequery/postgres': '0.1.0',
  })) {
    const range = getDependencyVersion(project, name);
    if (!range) continue;
    const required = `>=${minimum}`;
    const incompatible = semver.validRange(range) && !semver.intersects(range, required);
    // A broad range can still have an older version installed from the lockfile.
    const installed = incompatible ? undefined : (await readProjectPackageJson(path.join(process.cwd(), 'node_modules', name)))?.version;
    if (incompatible || (installed && semver.valid(installed) && semver.lt(installed, minimum))) {
      throw new Error(`Postgres requires ${name} ${required}. Upgrade ${name} from ${installed ?? range} and rerun hypequery init.`);
    }
  }
}

/**
 * `canaryVersions` maps each hypequery package to the canary this CLI was built
 * with. A canary run publishes only changed packages, so siblings can be at
 * older canaries than the CLI. Builds without the map share one version.
 */
export function resolveScaffoldPackages(
  cliVersion: string | undefined,
  style: ScaffoldStyle = 'queries',
  database: ScaffoldDatabase = 'clickhouse',
  canaryVersions: Record<string, string> = {},
): string[] {
  const canary = (name: string) => `${name}@${canaryVersions[name] ?? cliVersion}`;
  const includeDatasets = style === 'datasets';
  const includeChdb = database === 'chdb';

  if (database === 'postgres') {
    // Datasets over the Postgres engine; no ClickHouse builder.
    const names = ['@hypequery/postgres', '@hypequery/datasets', '@hypequery/serve'];
    return [
      ...(isCanaryVersion(cliVersion) ? names.map(canary) : names),
      'pg',
      `zod@${ZOD_SCAFFOLD_VERSION}`,
    ];
  }

  if (isCanaryVersion(cliVersion)) {
    return [
      canary('@hypequery/clickhouse'),
      canary('@hypequery/serve'),
      ...(includeDatasets ? [canary('@hypequery/datasets')] : []),
      `zod@${ZOD_SCAFFOLD_VERSION}`,
      ...(includeChdb ? [`chdb@${CHDB_SCAFFOLD_VERSION}`] : []),
    ];
  }

  return [
    ...STABLE_SCAFFOLD_PACKAGES,
    ...(includeDatasets ? ['@hypequery/datasets'] : []),
    ...(includeChdb ? [`chdb@${CHDB_SCAFFOLD_VERSION}`] : []),
  ];
}

/** The oldest Zod 3 that Serve's `zod` peer range (`^3.23.8 || ^4.0.0`) accepts. */
const SERVE_MIN_ZOD_3 = [3, 23, 8] as const;

/**
 * Whether a project's `zod` range can only resolve versions Serve accepts:
 * its lowest version, the first `x.y.z` in it (missing parts count as 0), is
 * Zod 4 or at least 3.23.8. So `^3.23.8`, `~4.1.0` and `4` are kept, while
 * `3.1.0`, `~3.1.0` and `3` are upgraded. Tags such as `latest` are upgraded.
 */
function isServeCompatibleZodRange(range: string): boolean {
  const match = /(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(range);
  if (!match) return false;
  const [major, minor, patch] = [match[1], match[2], match[3]].map(part => Number(part ?? 0));
  if (major === 4) return true;
  if (major !== 3) return false;
  const [, minMinor, minPatch] = SERVE_MIN_ZOD_3;
  return minor > minMinor || (minor === minMinor && patch >= minPatch);
}

function shouldInstallPackage(pkgJson: PackageJson, specifier: string): boolean {
  const name = packageNameFromSpecifier(specifier);
  const existingVersion = getDependencyVersion(pkgJson, name);

  if (!existingVersion) {
    return true;
  }

  // Serve accepts Zod 3 or Zod 4, so keep whichever the project already uses.
  if (name === 'zod' && isServeCompatibleZodRange(existingVersion)) {
    return false;
  }

  const desiredHasPinnedVersion = specifier.startsWith('@')
    ? specifier.indexOf('@', specifier.indexOf('/') + 1) !== -1
    : specifier.includes('@');

  if (!desiredHasPinnedVersion) {
    return false;
  }

  const desiredVersion = specifier.slice(name.length + 1);
  return existingVersion !== desiredVersion;
}

export async function installScaffoldDependencies(
  style: ScaffoldStyle = 'queries',
  database: ScaffoldDatabase = 'clickhouse',
) {
  if (process.env.HYPEQUERY_SKIP_INSTALL === '1') {
    return;
  }

  const [pkgJson, cliPkgJson] = await Promise.all([
    readProjectPackageJson(),
    readCliPackageJson(),
  ]);
  if (!pkgJson) {
    const packages = database === 'postgres' ? resolveScaffoldPackages(undefined, style, database) : [
      '@hypequery/clickhouse',
      '@hypequery/serve',
      ...(style === 'datasets' ? ['@hypequery/datasets'] : []),
      'zod',
      ...(database === 'chdb' ? ['chdb'] : []),
    ];
    const devPackages = database === 'postgres' ? ` (and ${POSTGRES_TYPES} as a dev dependency)` : '';
    logger.warn(`package.json not found. Install ${packages.join(', ')}${devPackages} manually.`);
    return;
  }

  // The generated Postgres client imports `pg`, which ships no types of its own.
  if (database === 'postgres' && shouldInstallPackage(pkgJson, POSTGRES_TYPES)) {
    await installDevDependency(POSTGRES_TYPES);
  }

  const requestedPackages = resolveScaffoldPackages(cliPkgJson?.version, style, database, cliPkgJson?.canaryVersions);
  const missing = requestedPackages.filter(pkg => shouldInstallPackage(pkgJson, pkg));
  if (missing.length === 0) {
    return;
  }

  const canary = isCanaryVersion(cliPkgJson?.version);
  const manager = detectPackageManager(pkgJson);
  const command = manager === 'npm' ? 'npm' : manager;
  const args = getInstallArgs(manager, missing, canary);

  logger.info(`Installing ${missing.join(', ')} with ${manager}...`);
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(command, args, {
        cwd: process.cwd(),
        stdio: childProcessStdio(),
      });
      child.on('error', reject);
      child.on('close', code => {
        if (code === 0) {
          resolve();
        } else {
          reject(new Error(`${command} exited with code ${code}`));
        }
      });
    });
    logger.success(`Installed ${missing.join(', ')}`);
  } catch (error) {
    logger.warn('Failed to install hypequery packages automatically.');
    logger.info(`Run manually: ${formatManualCommand(manager, missing, canary)}`);
    if (error instanceof Error && error.message) {
      logger.info(error.message);
    }
  }
}

const POSTGRES_TYPES = '@types/pg';

export const installServeDependencies = installScaffoldDependencies;

const DEV_FLAG: Record<PackageManager, string> = { pnpm: '-D', yarn: '-D', npm: '-D', bun: '-d' };

/** The command that adds `specifier` as a dev dependency of the project in `directory`. */
export async function devDependencyInstallCommand(specifier: string, directory = process.cwd()): Promise<string[]> {
  const pkgJson = await readProjectPackageJson(directory);
  const manager = detectPackageManager(pkgJson, directory);
  return [manager, manager === 'npm' ? 'install' : 'add', DEV_FLAG[manager], specifier];
}

/**
 * Add one dev dependency with the project's package manager. Resolves to false
 * (after saying why) when the install fails, so the caller can explain the
 * manual step instead.
 */
export async function installDevDependency(specifier: string, directory = process.cwd()): Promise<boolean> {
  const [command, ...args] = await devDependencyInstallCommand(specifier, directory);
  logger.info(`Installing ${specifier} with ${command}...`);
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(command!, args, { cwd: directory, stdio: childProcessStdio() });
      child.on('error', reject);
      child.on('close', code => (code === 0 ? resolve() : reject(new Error(`${command} exited with code ${code}`))));
    });
    logger.success(`Installed ${specifier}`);
    return true;
  } catch (error) {
    logger.warn(`Failed to install ${specifier}: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}
