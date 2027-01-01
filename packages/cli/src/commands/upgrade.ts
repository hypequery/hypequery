import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { exitWith } from '../utils/command-exit.js';
import { CliError } from '../utils/cli-error.js';
import { emitResult } from '../utils/machine-output.js';
import { logger } from '../utils/logger.js';
import { applyEdits, type UpgradeFinding } from '../utils/upgrade/findings.js';
import { scanProject } from '../utils/upgrade/scan-project.js';

export interface UpgradeOptions {
  /** Rewrite the calls that have a one-to-one replacement. */
  write?: boolean;
  /** Exit 1 when deprecated APIs are in use, or some code could not be checked, for CI. */
  check?: boolean;
}

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`;

/**
 * Reports every use of a hypequery API that the next major versions remove,
 * with its replacement. `--write` rewrites the ones whose meaning cannot
 * change; the rest are always left to the author. No project code is run.
 */
export async function upgradeCommand(directory = '.', options: UpgradeOptions = {}): Promise<void> {
  if (options.write && options.check) {
    throw new CliError('USAGE', '--write and --check cannot be used together.', { hint: 'Run --write first, then --check.' });
  }
  const root = path.resolve(directory);
  let scan;
  try {
    scan = scanProject(root);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new CliError('DIRECTORY_NOT_FOUND', `${directory} does not exist.`, { hint: 'Pass the directory of the project to scan.' });
    }
    throw error;
  }
  const relative = (file: string) => path.relative(process.cwd(), file) || file;

  if (scan.unresolved.length > 0) {
    logger.warn(`Could not read the types of ${scan.unresolved.join(', ')}, so some uses may be missing. Install dependencies and run this again.`);
  }

  const rewritten = options.write ? await writeFixes(scan.findings) : [];
  const remaining = options.write ? scan.findings.filter(finding => !finding.edit) : scan.findings;
  for (const finding of rewritten) logger.success(`${relative(finding.file)}:${finding.line} ${finding.api} → ${finding.edit!.text.replace(/: $/, '')}`);

  let file: string | undefined;
  for (const finding of remaining) {
    if (finding.file !== file) {
      file = finding.file;
      logger.newline();
      logger.info(relative(file));
    }
    logger.indent(`${finding.line}:${finding.column}  ${finding.api}${finding.removedIn ? ` (removed in ${finding.removedIn})` : ''}`);
    logger.indent(`  ${finding.replacement}`);
  }
  logger.newline();

  const complete = scan.unresolved.length === 0;
  const passed = !options.check || (complete && remaining.length === 0);
  const fixable = remaining.filter(finding => finding.edit).length;
  if (rewritten.length > 0) logger.success(`Rewrote ${plural(rewritten.length, 'use')}. Review the diff and run your type check.`);
  if (remaining.length === 0 && !complete) logger.warn(`Found no deprecated hypequery APIs in ${plural(scan.files, 'file')}, but the scan is incomplete.`);
  else if (remaining.length === 0) logger.success(`No deprecated hypequery APIs left in ${plural(scan.files, 'file')}.`);
  else {
    logger.info(`${plural(remaining.length, 'deprecated use')} in ${plural(new Set(remaining.map(finding => finding.file)).size, 'file')} (${scan.files} scanned).`);
    if (fixable > 0) logger.indent(`Run hypequery upgrade --write to rewrite ${fixable} of them.`);
  }

  emitResult({
    ok: passed,
    filesScanned: scan.files,
    rewritten: rewritten.map(finding => describe(finding, relative)),
    findings: remaining.map(finding => describe(finding, relative)),
    unresolved: scan.unresolved,
  });
  if (!passed) exitWith(1, 'failure', 'validation_failed');
}

function describe(finding: UpgradeFinding, relative: (file: string) => string) {
  return {
    file: relative(finding.file),
    line: finding.line,
    column: finding.column,
    rule: finding.rule,
    api: finding.api,
    replacement: finding.replacement,
    ...(finding.removedIn ? { removedIn: finding.removedIn } : {}),
    fixable: finding.edit !== undefined,
  };
}

async function writeFixes(findings: readonly UpgradeFinding[]): Promise<UpgradeFinding[]> {
  const fixes = findings.filter(finding => finding.edit);
  for (const file of new Set(fixes.map(finding => finding.file))) {
    const text = await readFile(file, 'utf8');
    await writeFile(file, applyEdits(text, fixes.filter(finding => finding.file === file).map(finding => finding.edit!)));
  }
  return fixes;
}
