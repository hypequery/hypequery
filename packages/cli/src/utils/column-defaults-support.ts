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
 * Whether the client scaffolded into `outputDir` can pass column defaults to
 * `createQueryBuilder`; a second type argument doesn't compile on an older
 * `@hypequery/clickhouse`. Finds the copy TypeScript will: the nearest one
 * installed at or above `outputDir`, else the nearest declared range. `init`
 * adds the latest to `projectDir` when its package.json doesn't declare one.
 */
export async function supportsColumnDefaults(outputDir: string, projectDir = process.cwd()): Promise<boolean> {
  const name = '@hypequery/clickhouse';
  const installRoot = path.resolve(projectDir);
  let declared: string | undefined;

  for (let directory = path.resolve(outputDir); ; directory = path.dirname(directory)) {
    const project = await readJson(path.join(directory, 'package.json'));
    const range = project?.dependencies?.[name] ?? project?.devDependencies?.[name];
    if (typeof range === 'string') declared ??= range;
    else if (project && directory === installRoot && declared === undefined) return true;

    const installed = semver.valid((await readJson(path.join(directory, 'node_modules', name, 'package.json')))?.version);
    if (installed) return semver.gte(installed, COLUMN_DEFAULTS_VERSION);
    if (directory === path.dirname(directory)) break;
  }

  if (declared === undefined) return true;
  const minimum = semver.validRange(declared) ? semver.minVersion(declared) : null;
  return minimum !== null && semver.gte(minimum, COLUMN_DEFAULTS_VERSION);
}
