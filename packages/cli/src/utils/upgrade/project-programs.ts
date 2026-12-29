import { createRequire } from 'node:module';
import path from 'node:path';
import type ts from 'typescript';
import { CliError } from '../cli-error.js';

export type TypeScript = typeof ts;

const EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];
const EXCLUDED = ['**/node_modules', '**/dist', '**/build', '**/out', '**/coverage', '**/.*'];

/** Loads the project's own TypeScript, so its syntax and types are read the way its build reads them. */
export function loadProjectTypeScript(root: string): TypeScript {
  for (const from of [path.join(root, 'package.json'), import.meta.url]) {
    try {
      const loaded = createRequire(from)('typescript') as TypeScript;
      if (typeof loaded.createProgram === 'function') return loaded;
    } catch {
      // Try the next location.
    }
  }
  throw new CliError('TYPESCRIPT_NOT_FOUND', '`hypequery upgrade` reads your code with TypeScript, which is not installed in this project.', {
    hint: 'Install it with `npm install --save-dev typescript` and run the command again.',
    telemetryCode: 'not_installed',
  });
}

function sourceFilesUnder(typescript: TypeScript, root: string): string[] {
  return typescript.sys
    .readDirectory(root, EXTENSIONS, EXCLUDED, ['**/*'])
    .filter(file => !/\.d\.[cm]?ts$/.test(file))
    .map(file => path.resolve(file));
}

/** The tsconfig files under `root`, deepest first, with the ones they reference. */
function findConfigs(typescript: TypeScript, root: string): string[] {
  const configs = typescript.sys
    .readDirectory(root, ['.json'], EXCLUDED, ['**/tsconfig*.json'])
    .map(file => path.resolve(file));
  const depth = (file: string) => file.split(path.sep).length;
  // `tsconfig.json` before variants such as `tsconfig.build.json` in the same folder.
  return configs.sort((a, b) => depth(b) - depth(a) || path.basename(a).length - path.basename(b).length || a.localeCompare(b));
}

export interface ProjectProgram {
  readonly program: ts.Program;
  /** Files to report on. Each project file belongs to exactly one program. */
  readonly files: readonly string[];
}

/**
 * Yields one program per tsconfig that owns files, then one for files no
 * tsconfig includes (scripts, plain JavaScript projects). Nothing is emitted.
 */
export function* projectPrograms(typescript: TypeScript, root: string): Generator<ProjectProgram> {
  const remaining = new Set(sourceFilesUnder(typescript, root));
  const overrides: ts.CompilerOptions = {
    noEmit: true, allowJs: true, checkJs: false, skipLibCheck: true, incremental: false, composite: false,
  };
  let fallback: ts.CompilerOptions | undefined;

  for (const config of findConfigs(typescript, root)) {
    const parsed = typescript.getParsedCommandLineOfConfigFile(config, overrides, {
      ...typescript.sys,
      onUnRecoverableConfigFileDiagnostic: () => undefined,
    });
    if (!parsed) continue;
    if (path.basename(config) === 'tsconfig.json') fallback = parsed.options;
    const files = parsed.fileNames.map(file => path.resolve(file)).filter(file => remaining.has(file));
    if (files.length === 0) continue;
    for (const file of files) remaining.delete(file);
    yield { program: typescript.createProgram(parsed.fileNames, { ...parsed.options, ...overrides }), files };
  }

  if (remaining.size > 0) {
    const files = [...remaining];
    const options: ts.CompilerOptions = fallback ?? {
      target: typescript.ScriptTarget.ESNext,
      module: typescript.ModuleKind.ESNext,
      moduleResolution: typescript.ModuleResolutionKind.Bundler,
      jsx: typescript.JsxEmit.Preserve,
    };
    yield { program: typescript.createProgram(files, { ...options, ...overrides }), files };
  }
}
