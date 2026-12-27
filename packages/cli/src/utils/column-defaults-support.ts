import { readFile } from 'node:fs/promises';
import path from 'node:path';
import semver from 'semver';

/** First `@hypequery/clickhouse` whose `createQueryBuilder` takes column defaults. */
const COLUMN_DEFAULTS_VERSION = '2.17.0';

async function readJson(file: string): Promise<Record<string, any> | undefined> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether the scaffolded client can pass column defaults to
 * `createQueryBuilder`. `init` keeps a `@hypequery/clickhouse` the project
 * already depends on, and a second type argument doesn't compile on an older
 * one. A project without the package gets the latest, which does.
 */
export async function supportsColumnDefaults(directory = process.cwd()): Promise<boolean> {
  const name = '@hypequery/clickhouse';
  const project = await readJson(path.join(directory, 'package.json'));
  const range = project?.dependencies?.[name] ?? project?.devDependencies?.[name];
  if (typeof range !== 'string') return true;

  const installed = (await readJson(path.join(directory, 'node_modules', name, 'package.json')))?.version;
  const version = semver.valid(installed) ?? (semver.validRange(range) ? semver.minVersion(range)?.version : undefined);
  return version !== undefined && semver.gte(version, COLUMN_DEFAULTS_VERSION);
}
