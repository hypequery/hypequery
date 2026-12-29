import type ts from 'typescript';
import type { TypeScript } from './project-programs.js';
import { MEMBER_RULES, OPTION_RULES } from './rules.js';

/**
 * Every member or option name that could be deprecated: the ones with a rule,
 * and the ones tagged `@deprecated` in the given declaration files. Checking a
 * name against this set first spares a type lookup for almost every expression.
 */
export function deprecatedNames(typescript: TypeScript, declarations: readonly ts.SourceFile[]): ReadonlySet<string> {
  const names = new Set([...MEMBER_RULES, ...OPTION_RULES].map(rule => rule.name));
  const visit = (node: ts.Node): void => {
    const name = (node as ts.NamedDeclaration).name;
    if (name && (typescript.isIdentifier(name) || typescript.isStringLiteral(name)) && typescript.getJSDocDeprecatedTag(node)) {
      names.add(name.text);
    }
    typescript.forEachChild(node, visit);
  };
  for (const file of declarations) {
    if (file.text.includes('@deprecated')) visit(file);
  }
  return names;
}
