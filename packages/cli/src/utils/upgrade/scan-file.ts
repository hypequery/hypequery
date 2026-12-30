import type ts from 'typescript';
import { findingFor, type TextEdit, type UpgradeFinding } from './findings.js';
import type { TypeScript } from './project-programs.js';
import { EXPORT_RULES, MEMBER_RULES, MODULE_RULES, OPTION_RULES, type OptionRule, type UpgradeRule } from './rules.js';

export interface ScanContext {
  readonly typescript: TypeScript;
  readonly checker: ts.TypeChecker;
  readonly packageOf: (file: string) => string | undefined;
  /** Member and option names worth looking up. */
  readonly names: ReadonlySet<string>;
}

/** `@hypequery/...` packages, but not the project's own packages of another scope. */
const isHypequeryPackage = (name: string | undefined): name is string => name?.startsWith('@hypequery/') === true;

/** Reports every use of a deprecated hypequery API in one source file. */
export function scanFile(source: ts.SourceFile, context: ScanContext): UpgradeFinding[] {
  const { typescript: t, checker, packageOf, names } = context;
  const findings: UpgradeFinding[] = [];
  const reported = new Set<number>();
  /** Imported or destructured names, reported where they are used. */
  const tracked = new Map<ts.Symbol, { rule: UpgradeRule; api: string; node: ts.Node; used: boolean }>();

  const report = (node: ts.Node, rule: UpgradeRule, api: string, edit?: TextEdit) => {
    const start = node.getStart(source);
    if (reported.has(start)) return;
    reported.add(start);
    const { line, character } = source.getLineAndCharacterOfPosition(start);
    findings.push(findingFor(rule, api, { file: source.fileName, line: line + 1, column: character + 1, start }, edit));
  };

  const declarationsOf = (symbol: ts.Symbol | undefined) => symbol?.declarations ?? [];
  const declaredIn = (symbol: ts.Symbol | undefined, pkg: string) =>
    declarationsOf(symbol).some(declaration => packageOf(declaration.getSourceFile().fileName) === pkg);
  const ownerName = (declaration: ts.Declaration): string | undefined => {
    const { parent } = declaration;
    return parent && (t.isClassLike(parent) || t.isInterfaceDeclaration(parent)) ? parent.name?.text : undefined;
  };

  /** A rule made from an installed package's own `@deprecated` tag. */
  const ruleFromTag = (node: ts.Node | undefined): UpgradeRule | undefined => {
    if (!node || !isHypequeryPackage(packageOf(node.getSourceFile().fileName))) return undefined;
    const tag = t.getJSDocDeprecatedTag(node);
    if (!tag) return undefined;
    const text = t.getTextOfJSDocComment(tag.comment)?.replace(/\s+/g, ' ').trim();
    return { id: 'deprecated', replacement: text || 'Deprecated in the installed version.', removedIn: '' };
  };

  /** An overload counts only when the call resolves to it; otherwise every declaration must be deprecated. */
  const ruleFromSymbolTag = (symbol: ts.Symbol | undefined, call?: ts.CallLikeExpression): UpgradeRule | undefined => {
    const declarations = declarationsOf(symbol);
    if (declarations.length === 0) return undefined;
    if (call && declarations.length > 1) return ruleFromTag(checker.getResolvedSignature(call)?.getDeclaration());
    const rules = declarations.map(ruleFromTag);
    return rules.every(Boolean) ? rules[0] : undefined;
  };

  const memberRule = (symbol: ts.Symbol | undefined, name: string, call: ts.CallExpression | undefined) => {
    for (const rule of MEMBER_RULES) {
      if (rule.name !== name || !declaredIn(symbol, rule.package)) continue;
      if (rule.owner && !declarationsOf(symbol).some(declaration => rule.owner!.test(ownerName(declaration) ?? ''))) continue;
      if (rule.minArguments !== undefined) {
        if (!call) continue;
        const enough = call.arguments.length >= rule.minArguments || call.arguments.some(t.isSpreadElement);
        if (!enough) continue;
      }
      return rule;
    }
    return ruleFromSymbolTag(symbol, call);
  };

  const importRule = (moduleName: string, name: string, specifier: ts.Node): UpgradeRule | undefined => {
    const known = MODULE_RULES.get(moduleName) ?? EXPORT_RULES.get(`${moduleName}#${name}`);
    if (known || !moduleName.startsWith('@hypequery/')) return known;
    const moduleNode = importedModule(specifier);
    const moduleSymbol = moduleNode && checker.getSymbolAtLocation(moduleNode);
    const exported = moduleSymbol && checker.getExportsOfModule(moduleSymbol).find(symbol => symbol.name === name);
    if (!exported) return undefined;
    if (!(exported.flags & t.SymbolFlags.Alias)) return ruleFromSymbolTag(exported);
    return declarationsOf(exported).map(ruleFromTag).find(Boolean) ?? ruleFromSymbolTag(checker.getAliasedSymbol(exported));
  };

  const importedModule = (node: ts.Node): ts.Expression | undefined => {
    let current: ts.Node | undefined = node;
    while (current && !t.isImportDeclaration(current) && !t.isExportDeclaration(current)) current = current.parent;
    return current?.moduleSpecifier;
  };

  const track = (name: ts.Node, node: ts.Node, rule: UpgradeRule, api: string) => {
    const symbol = checker.getSymbolAtLocation(name);
    if (symbol) tracked.set(symbol, { rule, api, node, used: false });
    else report(node, rule, api);
  };

  const visitImport = (node: ts.ImportDeclaration) => {
    if (!t.isStringLiteral(node.moduleSpecifier)) return;
    const moduleName = node.moduleSpecifier.text;
    const bindings = node.importClause?.namedBindings;
    const moduleRule = MODULE_RULES.get(moduleName);
    if (moduleRule) {
      report(node.moduleSpecifier, moduleRule, moduleName);
      return;
    }
    if (!bindings || !t.isNamedImports(bindings)) return;
    for (const specifier of bindings.elements) {
      const name = (specifier.propertyName ?? specifier.name).text;
      const rule = importRule(moduleName, name, specifier);
      if (rule) track(specifier.name, specifier, rule, name);
    }
  };

  const visitReExport = (node: ts.ExportDeclaration) => {
    if (!node.moduleSpecifier || !t.isStringLiteral(node.moduleSpecifier)) return;
    const moduleName = node.moduleSpecifier.text;
    const moduleRule = MODULE_RULES.get(moduleName);
    if (moduleRule) report(node.moduleSpecifier, moduleRule, moduleName);
    else if (node.exportClause && t.isNamedExports(node.exportClause)) {
      for (const specifier of node.exportClause.elements) {
        const name = (specifier.propertyName ?? specifier.name).text;
        const rule = importRule(moduleName, name, specifier);
        if (rule) report(specifier, rule, name);
      }
    }
  };

  /** `require('…')` and `import('…')` of a removed entry point. */
  const visitModuleCall = (node: ts.CallExpression) => {
    const [argument] = node.arguments;
    const loads = node.expression.kind === t.SyntaxKind.ImportKeyword
      || (t.isIdentifier(node.expression) && node.expression.text === 'require');
    if (!loads || !argument || !t.isStringLiteralLike(argument)) return;
    const rule = MODULE_RULES.get(argument.text);
    if (rule) report(argument, rule, argument.text);
  };

  const callOf = (node: ts.Expression): ts.CallExpression | undefined =>
    t.isCallExpression(node.parent) && node.parent.expression === node ? node.parent : undefined;

  /** The property read; for `value[key]`, the key's value rather than the variable's name. */
  const memberName = (node: ts.PropertyAccessExpression | ts.ElementAccessExpression): string | undefined => {
    if (t.isPropertyAccessExpression(node)) return node.name.text;
    const key = node.argumentExpression;
    if (t.isStringLiteralLike(key)) return key.text;
    const type = checker.getTypeAtLocation(key);
    return type.isStringLiteral() ? type.value : undefined;
  };

  const visitMember = (node: ts.PropertyAccessExpression | ts.ElementAccessExpression) => {
    const nameNode = t.isPropertyAccessExpression(node) ? node.name : node.argumentExpression;
    const name = memberName(node);
    if (name === undefined) return;
    const receiver = t.isIdentifier(node.expression) ? checker.getSymbolAtLocation(node.expression) : undefined;
    const namespaceImport = receiver?.declarations?.find(t.isNamespaceImport);
    if (namespaceImport) {
      const specifier = namespaceImport.parent.parent.moduleSpecifier;
      const rule = t.isStringLiteral(specifier) ? importRule(specifier.text, name, namespaceImport) : undefined;
      if (rule) report(nameNode, rule, name);
      return;
    }
    if (!names.has(name)) return;
    const type = checker.getTypeAtLocation(node.expression);
    const symbol = checker.getPropertyOfType(checker.getApparentType(checker.getNonNullableType(type)), name)
      ?? checker.getSymbolAtLocation(nameNode);
    const rule = memberRule(symbol, name, callOf(node));
    if (!rule) return;
    // Only a plain `value.method` whose installed type already has the new name.
    const fixable = rule.fix?.kind === 'rename-method'
      && t.isPropertyAccessExpression(node)
      && checker.getPropertyOfType(checker.getNonNullableType(type), rule.fix.to) !== undefined;
    report(nameNode, rule, name, fixable
      ? { start: nameNode.getStart(source), end: nameNode.getEnd(), text: rule.fix!.to }
      : undefined);
  };

  /** `const { useMetric } = createAnalyticsHooks(...)`. */
  const visitBinding = (node: ts.BindingElement) => {
    if (!t.isObjectBindingPattern(node.parent)) return;
    const key = node.propertyName ?? node.name;
    if (!t.isIdentifier(key) || !names.has(key.text)) return;
    const symbol = checker.getPropertyOfType(checker.getTypeAtLocation(node.parent), key.text);
    const rule = memberRule(symbol, key.text, undefined);
    if (!rule) return;
    if (t.isIdentifier(node.name)) track(node.name, node, rule, key.text);
    else report(node, rule, key.text);
  };

  /** An option of the expected type; for a union, of any member that has it. */
  const expectedOption = (expected: ts.Type, name: string): ts.Symbol | undefined => {
    const type = checker.getNonNullableType(checker.getBaseConstraintOfType(expected) ?? expected);
    const members = type.isUnion() ? type.types : [type];
    return members.map(member => checker.getPropertyOfType(member, name)).find(Boolean);
  };

  const optionRule = (expected: ts.Type | undefined, name: string): { rule: UpgradeRule; option?: OptionRule } | undefined => {
    const symbol = expected && expectedOption(expected, name);
    if (!symbol) return undefined;
    const option = OPTION_RULES.find(rule => rule.name === name && declaredIn(symbol, rule.package));
    if (option) return { rule: option, option };
    const tagged = ruleFromSymbolTag(symbol);
    return tagged && { rule: tagged };
  };

  const visitOptions = (node: ts.ObjectLiteralExpression) => {
    const relevant = node.properties.some(property => t.isSpreadAssignment(property)
      || (property.name && (t.isIdentifier(property.name) || t.isStringLiteral(property.name)) && names.has(property.name.text)));
    const expected = relevant ? checker.getContextualType(node) : undefined;
    if (!expected) return;
    for (const property of node.properties) {
      if (t.isSpreadAssignment(property)) {
        reportOptionsValue(property.expression, expected);
        continue;
      }
      const { name } = property;
      if (!name || (!t.isIdentifier(name) && !t.isStringLiteral(name))) continue;
      if (!names.has(name.text)) continue;
      const match = optionRule(expected, name.text);
      if (match) report(name, match.rule, name.text, renameOption(node, property, name, match.option));
    }
  };

  const renameOption = (
    literal: ts.ObjectLiteralExpression,
    property: ts.ObjectLiteralElementLike,
    name: ts.Identifier | ts.StringLiteral,
    option: OptionRule | undefined,
  ): TextEdit | undefined => {
    if (option?.fix?.kind !== 'rename-option') return undefined;
    // A spread, a computed key or the other option could also set the new name; which one wins is not ours to choose.
    const ambiguous = literal.properties.some(other => other !== property && (
      t.isSpreadAssignment(other)
      || (other.name && t.isComputedPropertyName(other.name))
      || (other.name && (t.isIdentifier(other.name) || t.isStringLiteral(other.name))
        && (other.name.text === option.fix!.to || other.name.text === option.name))));
    if (ambiguous) return undefined;
    const start = name.getStart(source);
    if (t.isShorthandPropertyAssignment(property)) return { start, end: start, text: `${option.fix.to}: ` };
    return t.isPropertyAssignment(property) ? { start, end: name.getEnd(), text: option.fix.to } : undefined;
  };

  /** Options built elsewhere and passed in: reported where they are passed, never rewritten. */
  const reportOptionsValue = (value: ts.Expression, expected: ts.Type) => {
    for (const rule of OPTION_RULES) {
      if (!declaredIn(expectedOption(expected, rule.name), rule.package)) continue;
      const actual = checker.getPropertyOfType(checker.getTypeAtLocation(value), rule.name);
      if (!actual) continue;
      // A value already typed as the options type says nothing about which keys are set.
      if (declarationsOf(actual).some(declaration => packageOf(declaration.getSourceFile().fileName) === rule.package)) continue;
      report(value, rule, rule.name);
    }
  };

  const visitArguments = (node: ts.CallExpression | ts.NewExpression) => {
    const values = (node.arguments ?? []).flatMap((argument, index) =>
      // Literals are read as options or cannot hold any; the rest may be options built elsewhere.
      t.isIdentifier(argument) || t.isPropertyAccessExpression(argument) || t.isCallExpression(argument) ? [{ argument, index }] : []);
    if (values.length === 0) return;
    // Read the parameters, not the resolved call: that would type-check every argument in the project.
    const callee = checker.getTypeAtLocation(node.expression);
    const signatures = t.isNewExpression(node) ? callee.getConstructSignatures() : callee.getCallSignatures();
    for (const { argument, index } of values) {
      for (const signature of signatures) {
        const parameter = signature.parameters[index];
        if (parameter) reportOptionsValue(argument, checker.getTypeOfSymbolAtLocation(parameter, node));
      }
    }
  };

  const collect = (node: ts.Node): void => {
    if (t.isImportDeclaration(node)) visitImport(node);
    else if (t.isExportDeclaration(node)) visitReExport(node);
    else if (t.isBindingElement(node)) visitBinding(node);
    t.forEachChild(node, collect);
  };

  const visit = (node: ts.Node): void => {
    if (t.isImportDeclaration(node)) return;
    if (t.isPropertyAccessExpression(node) || t.isElementAccessExpression(node)) visitMember(node);
    else if (t.isObjectLiteralExpression(node)) visitOptions(node);
    if (t.isCallExpression(node)) visitModuleCall(node);
    if (t.isCallExpression(node) || t.isNewExpression(node)) visitArguments(node);
    if (t.isIdentifier(node) && trackedNames.has(node.text)) visitReference(node);
    t.forEachChild(node, visit);
  };

  const visitReference = (node: ts.Identifier) => {
    const symbol = t.isShorthandPropertyAssignment(node.parent)
      ? checker.getShorthandAssignmentValueSymbol(node.parent)
      : t.isExportSpecifier(node.parent) && !node.parent.parent.parent.moduleSpecifier
        ? checker.getExportSpecifierLocalTargetSymbol(node.parent)
        : checker.getSymbolAtLocation(node);
    const target = symbol && tracked.get(symbol);
    if (!target || t.isBindingElement(node.parent)) return;
    target.used = true;
    report(node, target.rule, target.api);
  };

  collect(source);
  const trackedNames = new Set([...tracked.keys()].map(symbol => symbol.name));
  visit(source);
  for (const target of tracked.values()) {
    if (!target.used) report(target.node, target.rule, target.api);
  }
  return findings;
}
