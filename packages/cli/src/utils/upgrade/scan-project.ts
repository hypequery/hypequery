import { realpathSync } from 'node:fs';
import path from 'node:path';
import { deprecatedNames } from './deprecated-names.js';
import { sortFindings, type UpgradeFinding } from './findings.js';
import { createPackageLookup } from './package-of-file.js';
import { loadProjectTypeScript, projectPrograms, type TypeScript } from './project-programs.js';
import { scanFile } from './scan-file.js';
import { scanScripts } from './scan-scripts.js';

export interface ProjectScan {
  readonly files: number;
  readonly findings: readonly UpgradeFinding[];
  /** `@hypequery/*` modules the project imports but TypeScript cannot resolve. */
  readonly unresolved: readonly string[];
}

/** Scans every source file under `directory`, plus the scripts of each package.json. */
export function scanProject(directory: string, typescript?: TypeScript): ProjectScan {
  const root = realpathSync(directory);
  const t = typescript ?? loadProjectTypeScript(root);
  const packageOf = createPackageLookup();
  const findings: UpgradeFinding[] = [];
  const unresolved = new Set<string>();
  let files = 0;

  for (const project of projectPrograms(t, root)) {
    const checker = project.program.getTypeChecker();
    // Without hypequery's types in the program, only an import can name one of its APIs.
    const declarations = project.program.getSourceFiles().filter(({ fileName, isDeclarationFile }) =>
      isDeclarationFile && packageOf(fileName)?.startsWith('@hypequery/'));
    const names = deprecatedNames(t, declarations);
    for (const file of project.files) {
      const source = project.program.getSourceFile(file);
      if (!source) continue;
      files += 1;
      if (declarations.length === 0 && !source.text.includes('@hypequery/')) continue;
      findings.push(...scanFile(source, { typescript: t, checker, packageOf, names }).map(finding => ({ ...finding, file })));
      for (const statement of source.statements) {
        if (!t.isImportDeclaration(statement) || !t.isStringLiteral(statement.moduleSpecifier)) continue;
        const name = statement.moduleSpecifier.text;
        if (name.startsWith('@hypequery/') && !name.endsWith('.css') && !checker.getSymbolAtLocation(statement.moduleSpecifier)) unresolved.add(name);
      }
    }
  }

  const manifests = t.sys.readDirectory(root, ['.json'], ['**/node_modules', '**/dist', '**/.*'], ['**/package.json']);
  for (const manifest of manifests) findings.push(...scanScripts(path.resolve(manifest)));
  return { files, findings: sortFindings(findings), unresolved: [...unresolved].sort() };
}
