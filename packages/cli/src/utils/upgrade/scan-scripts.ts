import { readFileSync } from 'node:fs';
import { findingFor, type UpgradeFinding } from './findings.js';
import { SCRIPT_RULES } from './rules.js';

/** Reports removed executables named in a package.json's scripts. */
export function scanScripts(file: string, text = readFileSync(file, 'utf8')): UpgradeFinding[] {
  let scripts: unknown;
  try {
    scripts = (JSON.parse(text) as { scripts?: unknown }).scripts;
  } catch {
    return [];
  }
  if (!scripts || typeof scripts !== 'object') return [];
  const findings: UpgradeFinding[] = [];
  for (const command of new Set(Object.values(scripts))) {
    if (typeof command !== 'string') continue;
    for (const [executable, rule] of SCRIPT_RULES) {
      if (!command.split(/[\s;&|()]+/).includes(executable)) continue;
      const literal = JSON.stringify(command);
      for (let at = text.indexOf(literal); at !== -1; at = text.indexOf(literal, at + literal.length)) {
        const start = at + literal.indexOf(executable);
        const before = text.slice(0, start).split('\n');
        findings.push(findingFor(rule, executable, { file, line: before.length, column: before.at(-1)!.length + 1, start }));
      }
    }
  }
  return findings;
}
