import { filterLeaves, filterTreeErrors } from './filter-tree.js';
import { validateShiftMeasures } from './shift-measure-validation.js';
/**
 * Definition-time structural validation for `dataset()`.
 *
 * Every check here runs when the dataset is *constructed*, not when it is
 * queried. A dataset is normally defined at module scope, so a malformed model
 * fails at import — in the build, in CI, and in the first test that touches the
 * module — instead of on the first request that happens to exercise the broken
 * part. The alternative is a typo in `tenantKey` that constructs cleanly, passes
 * review, and is discovered by a query that quietly returns another tenant's
 * rows.
 *
 * Two categories of check live here:
 *
 * - **Identifier safety.** `source`, `tenantKey`, `timeKey`, `timeKeys`, dimension columns
 *   and measure fields are all interpolated into SQL as identifiers. They are
 *   validated once here rather than trusted at every call site that builds a
 *   predicate from them.
 * - **Raw SQL shape.** The `sql` escape hatch on dimensions and measures is an
 *   expression, never a statement. A value carrying a statement terminator or a
 *   comment is rejected structurally, so it cannot become a second statement or
 *   comment out the rest of a clause.
 */

import type {
  FieldType,
  DatasetConfig,
  DatasetMeasureDefinition,
  DimensionDefinition,
  MeasureDefinition,
  MeasureFilterNode,
  RelationshipDefinition,
  SemanticFiltersDefinition,
} from '../types.js';
import { escapeRegExp, isSafeSQLIdentifier, stripSqlLiterals } from '../sql-utils.js';
import { assertTenantScopedSqlSource, isDatasetSqlSource, resolveDatasetSqlSource } from './sql-dataset-source.js';
import { clickhouseDatasetSqlDialect } from './clickhouse-dataset-sql-dialect.js';
import { rawSqlErrorMessage } from './raw-sql-dialect-check.js';
import { protocolFieldSqlQualifiers } from '@hypequery/protocol';
import { fieldSqlError } from './field-sql-validation.js';
import { SEMANTIC_FILTER_OPERATORS, SEMANTIC_NULL_CHECK_OPERATORS, isSemanticFilterOperator } from '../constants.js';
import { validateDerivedMeasures } from './derived-measure-validation.js';
import { isBaseMeasure, isDerivedMeasure, isWindowMeasure, isShiftMeasure, isMultiStageMeasure } from './dataset-measures.js';
import { validateWindowMeasures } from './window-measure-validation.js';
import { validateMultiStageMeasures } from './multi-stage-measure-validation.js';
import { validateDatasetAgentMetadata } from './semantic-metadata-validation.js';
import { AGGREGATE_STATE_FUNCTIONS, isAggregateStateFunction } from './aggregate-state-functions.js';

type AnyDimensions = Record<string, DimensionDefinition>;
type AnyMeasures = Record<string, DatasetMeasureDefinition>;
type AnyRelationships = Record<string, RelationshipDefinition>;

/** Dataset, dimension and measure names address fields as `<relationship>.<dimension>`. */
const QUALIFIED_SEPARATOR = '.';

function fail(datasetName: string, message: string): never {
  throw new Error(`Invalid dataset "${datasetName}": ${message}`);
}

/**
 * Validates a possibly-qualified physical name such as `orders` or
 * `analytics.orders`. Each segment must stand alone as a safe identifier, so a
 * qualified name cannot smuggle anything past the per-segment check.
 */
function isSafeQualifiedName(value: string, maxSegments: number): boolean {
  const segments = value.split(QUALIFIED_SEPARATOR);
  if (segments.length > maxSegments) {
    return false;
  }
  return segments.every(isSafeSQLIdentifier);
}

function assertSafeColumn(
  datasetName: string,
  value: string,
  context: string,
): void {
  if (!isSafeSQLIdentifier(value)) {
    fail(
      datasetName,
      `${context} "${value}" is not a safe column identifier. It is interpolated into SQL, so it ` +
      'must contain only letters, numbers and underscores, and start with a letter or underscore.',
    );
  }
}

/**
 * Validates a semantic name — a dimension or measure key.
 *
 * These are not physical columns, but they are identifiers: they appear in query
 * inputs, generated tool schemas, and protocol artifacts, where the strict
 * identifier grammar applies. Rejecting here beats failing later during artifact
 * production, which is far from the definition that caused it.
 */
function assertSafeName(
  datasetName: string,
  kind: 'dimension' | 'measure',
  name: string,
): void {
  if (!isSafeSQLIdentifier(name)) {
    fail(
      datasetName,
      `${kind} name "${name}" must contain only letters, numbers and underscores, and start ` +
      'with a letter or underscore, so it stays a valid identifier in generated artifacts.',
    );
  }
}

/**
 * Checks a raw `sql` expression and the dependencies declared alongside it.
 *
 * Both directions are checked. A declared dependency the expression never
 * references means the definition claims a column it does not read. A column
 * read but not declared (RFC 0033) is refused by the field-SQL check below,
 * which also refuses anything that reads outside the current row of the
 * dataset's own source: subqueries, joins, table references, lookups and
 * other tables' qualifiers.
 */
function validateRawSql(
  datasetName: string,
  kind: 'dimension' | 'measure',
  name: string,
  sql: string,
  dependencies: readonly string[] | undefined,
  qualifiers: readonly string[],
): void {
  if (sql.trim().length === 0) {
    fail(datasetName, `${kind} "${name}" declares an empty sql expression.`);
  }

  // Definitions are engine-neutral, so this checks ClickHouse lexical rules;
  // compilation re-checks under any other engine's rules (raw-sql-dialect-check).
  // An unterminated quote is itself a rejection: left as data, an open quote
  // would hide everything after it.
  const lexicalError = clickhouseDatasetSqlDialect.rawSqlExpressionError(sql);
  if (lexicalError) fail(datasetName, rawSqlErrorMessage(kind, name, lexicalError));
  // A quoted identifier is a column reference, so the dependency check below
  // needs its text even though the terminator check above must not see it.
  const referenceable = stripSqlLiterals(sql, { keepQuotedIdentifiers: true });

  for (const dependency of dependencies ?? []) {
    // Dependencies are qualified identifiers (`analytics.orders.amount`); the
    // expression references the column itself, so the final segment is what has
    // to appear in it. Escaped before it becomes a pattern: a raw value carrying
    // regex syntax would either throw at construction or match something else.
    const segments = dependency.split(QUALIFIED_SEPARATOR);
    const column = segments[segments.length - 1] ?? '';
    if (column.length === 0 || !new RegExp(`\\b${escapeRegExp(column)}\\b`).test(referenceable)) {
      fail(
        datasetName,
        `${kind} "${name}" declares dependency "${dependency}", but its sql expression never ` +
        'references it. A dependency the expression does not read makes the definition claim ' +
        'a column it never touches.',
      );
    }
  }

  const fieldError = fieldSqlError(kind, name, sql, dependencies, qualifiers);
  if (fieldError) fail(datasetName, fieldError);
}

function validateDimensions(datasetName: string, dimensions: AnyDimensions, qualifiers: readonly string[]): void {
  for (const [name, definition] of Object.entries(dimensions)) {
    if (name.includes(QUALIFIED_SEPARATOR)) {
      fail(
        datasetName,
        `dimension "${name}" cannot contain "." because qualified fields are addressed as ` +
        '"<relationship>.<dimension>".',
      );
    }

    // The name is a semantic identifier in its own right — it appears in
    // protocol artifacts and query inputs — so it is checked whether or not an
    // explicit column stands in for it below. Without this, the check silently
    // depended on the column being omitted.
    assertSafeName(datasetName, 'dimension', name);

    if (definition.sql !== undefined) {
      validateRawSql(datasetName, 'dimension', name, definition.sql, definition.dependencies, qualifiers);
      continue;
    }

    // A dimension with no explicit column is backed by a column of the same name.
    assertSafeColumn(datasetName, definition.column ?? name, `dimension "${name}" column`);
  }
}

function assertSemanticOperator(
  datasetName: string,
  operator: unknown,
  context: string,
): void {
  if (!isSemanticFilterOperator(operator)) {
    fail(
      datasetName,
      `${context} uses unsupported operator "${String(operator)}". ` +
      `Supported: ${[...SEMANTIC_FILTER_OPERATORS, ...SEMANTIC_NULL_CHECK_OPERATORS].join(', ')}.`,
    );
  }
}

/**
 * Validates the declared filter map. A filter's `field` names the dimension it
 * filters on; when it is not a declared dimension it falls through to SQL as a
 * bare column, so it must then be a safe identifier.
 */
function validateFilters(
  datasetName: string,
  filters: SemanticFiltersDefinition | undefined,
  dimensions: AnyDimensions,
): void {
  for (const [name, definition] of Object.entries(filters ?? {})) {
    // JavaScript callers can omit `field`; never let it stringify to "undefined".
    if (typeof definition.field !== 'string') {
      fail(datasetName, `filter "${name}" must name a field.`);
    }
    if (!Object.hasOwn(dimensions, definition.field)) {
      assertSafeColumn(datasetName, definition.field, `filter "${name}" field`);
    }
    for (const operator of definition.operators ?? []) {
      assertSemanticOperator(datasetName, operator, `filter "${name}"`);
    }
  }
}

/**
 * Validates a measure's fixed filters. These are rendered straight into the
 * aggregate's `if(...)` condition, so the field must resolve to a declared
 * dimension or filter, or else be a safe (optionally relationship-qualified)
 * identifier, and the operator must be one the renderer knows.
 */
function validateMeasureFilters(
  datasetName: string,
  measureName: string,
  filters: readonly MeasureFilterNode[],
  dimensions: AnyDimensions,
  declaredFilters: SemanticFiltersDefinition | undefined,
): void {
  for (const error of filterTreeErrors(filters)) fail(datasetName, `measure "${measureName}" filters: ${error}`);
  for (const filter of filterLeaves(filters)) {
    const context = `measure "${measureName}" filter on "${String(filter.field)}"`;
    if (typeof filter.field !== 'string') {
      fail(datasetName, `${context} must name a field.`);
    }
    const declared = Object.hasOwn(dimensions, filter.field)
      || (declaredFilters !== undefined && Object.hasOwn(declaredFilters, filter.field));
    if (!declared && !isSafeQualifiedName(filter.field, 2)) {
      fail(
        datasetName,
        `${context} is not a declared dimension or a safe column identifier. Measure filter ` +
        'fields are interpolated into SQL, so they must contain only letters, numbers and ' +
        'underscores (optionally "<relationship>.<field>").',
      );
    }
    assertSemanticOperator(datasetName, filter.operator, context);
  }
}

function validateMeasures(
  datasetName: string,
  measures: AnyMeasures,
  dimensions: AnyDimensions,
  declaredFilters: SemanticFiltersDefinition | undefined,
  qualifiers: readonly string[],
): void {
  for (const [name, definition] of Object.entries(measures)) {
    assertSafeName(datasetName, 'measure', name);

    if (typeof definition !== 'object' || definition === null) {
      fail(datasetName, `measure "${name}" must be created with measure.*().`);
    }
    if (isDerivedMeasure(definition) || isWindowMeasure(definition) || isShiftMeasure(definition) || isMultiStageMeasure(definition)) continue;
    if (definition.__type !== 'measure_definition') {
      fail(datasetName, `measure "${name}" must be created with measure.*().`);
    }

    if (definition.sql !== undefined) {
      validateRawSql(datasetName, 'measure', name, definition.sql, definition.dependencies, qualifiers);
    }

    validateMeasureFilters(datasetName, name, definition.filters ?? [], dimensions, declaredFilters);
    if (definition.aggregation === 'merge') {
      validateMergeMeasure(datasetName, name, definition);
    }

    // `field` and `argField` name either a declared dimension or a physical
    // column that the model deliberately does not expose (the `allowHiddenField`
    // case in metric validation). Either way the value reaches SQL, so a name
    // that is not a declared dimension must at least be a safe identifier.
    for (const [label, value] of [
      ['field', definition.field],
      ['argField', definition.argField],
    ] as const) {
      if (value === undefined || value in dimensions) {
        continue;
      }
      assertSafeColumn(datasetName, value, `measure "${name}" ${label}`);
    }
  }
}

/**
 * A merge measure names its state function (interpolated into SQL as
 * `<fn>Merge`) and reads a plain column: raw SQL or filters would wrap the
 * state column in an expression the `-Merge` combinator rejects.
 */
function validateMergeMeasure(datasetName: string, name: string, definition: MeasureDefinition): void {
  if (!isAggregateStateFunction(definition.stateFunction)) {
    fail(
      datasetName,
      `measure "${name}" merges unsupported aggregate state "${String(definition.stateFunction)}". ` +
      `Supported state functions: ${AGGREGATE_STATE_FUNCTIONS.join(', ')}.`,
    );
  }
  if (definition.filters?.length) {
    fail(datasetName, `measure "${name}" cannot have filters: merge measures read stored states.`);
  }
  if (definition.sql !== undefined) {
    fail(datasetName, `measure "${name}" cannot use sql: merge measures read a stored state column.`);
  }
}

/**
 * RFC 0028: a SQL source's declared columns are the only ones its dataset can
 * address, so every column reference must name one, bare or qualified with
 * the source's alias. References qualified with a relationship name belong to that relationship's target and aren't checked.
 */
function validateSqlSourceReferences(
  datasetName: string,
  config: DatasetConfig<AnyDimensions, AnyMeasures, AnyRelationships>,
  alias: string,
  columns: Readonly<Record<string, FieldType>>,
): void {
  const dimensions = config.dimensions ?? {};
  const relationships = config.relationships ?? {};
  const declared = (reference: string) => {
    const bare = reference.startsWith(`${alias}.`) ? reference.slice(alias.length + 1) : reference;
    return Object.hasOwn(columns, bare) ? bare : undefined;
  };
  const viaRelationship = (reference: string) => {
    const [head, ...rest] = reference.split(QUALIFIED_SEPARATOR);
    return rest.length > 0 && head !== undefined && Object.hasOwn(relationships, head);
  };
  const requireColumn = (reference: string, context: string) => {
    if (declared(reference) === undefined) {
      fail(
        datasetName,
        `${context} "${reference}" is not a column of the SQL source. Declare it in source.columns ` +
        `(declared: ${Object.keys(columns).join(', ')}).`,
      );
    }
  };
  const fieldOrColumn = (reference: string, context: string) => {
    if (!Object.hasOwn(dimensions, reference) && !viaRelationship(reference)) requireColumn(reference, context);
  };

  for (const [name, definition] of Object.entries(dimensions)) {
    if (definition.sql !== undefined) {
      for (const dependency of definition.dependencies ?? []) requireColumn(dependency, `dimension "${name}" dependency`);
      continue;
    }
    const column = definition.column ?? name;
    requireColumn(column, `dimension "${name}" column`);
    const type = columns[declared(column)!];
    if (type !== definition.fieldType) {
      fail(datasetName, `dimension "${name}" is ${definition.fieldType}, but source column "${column}" is declared ${type}.`);
    }
  }
  if (config.tenantKey !== undefined) requireColumn(config.tenantKey, 'tenantKey');
  for (const timeKey of [config.timeKey, ...(config.timeKeys ?? [])]) {
    if (timeKey !== undefined) fieldOrColumn(timeKey, 'time key');
  }
  for (const [name, definition] of Object.entries(config.filters ?? {})) {
    fieldOrColumn(definition.field, `filter "${name}" field`);
  }
  for (const [name, definition] of Object.entries(config.measures ?? {})) {
    if (!isBaseMeasure(definition)) continue;
    if (definition.sql !== undefined) {
      for (const dependency of definition.dependencies ?? []) requireColumn(dependency, `measure "${name}" dependency`);
    } else {
      for (const field of [definition.field, definition.argField]) {
        if (field !== undefined) fieldOrColumn(field, `measure "${name}" field`);
      }
    }
    for (const filter of filterLeaves(definition.filters)) {
      if (Object.hasOwn(config.filters ?? {}, filter.field)) continue;
      fieldOrColumn(filter.field, `measure "${name}" filter field`);
    }
  }
  for (const [name, relationship] of Object.entries(relationships)) {
    for (const key of relationship.keys ?? [{ from: relationship.from, to: relationship.to }]) {
      requireColumn(key.from, `relationship "${name}" key`);
    }
  }
}

function validateLimits(datasetName: string, limits: DatasetConfig['limits']): void {
  if (!limits) {
    return;
  }

  for (const [name, value] of Object.entries(limits)) {
    if (value === undefined) {
      continue;
    }
    if (!Number.isInteger(value) || value <= 0) {
      fail(
        datasetName,
        `limits.${name} must be a positive integer, received ${String(value)}.`,
      );
    }
  }
}

/**
 * Validates a dataset definition. Throws on the first problem found.
 *
 * Called by `dataset()` before the instance is built, so an invalid model never
 * becomes a queryable object.
 */
export function validateDatasetDefinition(
  name: string,
  config: DatasetConfig<AnyDimensions, AnyMeasures, AnyRelationships>,
): void {
  if (typeof name !== 'string' || name.trim().length === 0) {
    throw new Error('Invalid dataset: a non-empty dataset name is required.');
  }

  if (!isSafeSQLIdentifier(name)) {
    fail(
      name,
      'dataset names must contain only letters, numbers and underscores, and start with a letter ' +
      'or underscore, so they remain valid identifiers in generated artifacts.',
    );
  }

  let sqlSourceAlias: string | undefined;
  if (isDatasetSqlSource(config.source)) {
    const source = resolveDatasetSqlSource(name, config.source);
    sqlSourceAlias = source.alias;
    if (config.rowResolution !== undefined || config.final) {
      fail(
        name,
        'rowResolution and final apply to a table, not a SQL source. Write FROM <table> FINAL ' +
        '(and any deletion filter) inside the SQL instead.',
      );
    }
    validateSqlSourceReferences(name, config, source.alias, source.columns);
    if (config.tenantKey !== undefined) assertTenantScopedSqlSource(name, source, config.tenantKey);
  } else {
    if (typeof config.source !== 'string' || config.source.trim().length === 0) {
      fail(name, 'a non-empty source table is required.');
    }

    // `database.table` is the deepest qualification ClickHouse addresses.
    if (!isSafeQualifiedName(config.source, 2)) {
      fail(
        name,
        `source "${config.source}" is not a safe table identifier. Expected "table" or ` +
        '"database.table", each segment containing only letters, numbers and underscores.',
      );
    }
  }

  if (config.final !== undefined && typeof config.final !== 'boolean') {
    fail(name, 'final must be true or false.');
  }

  // The tenant key is the isolation boundary: it becomes a WHERE predicate on
  // every query against a tenant-scoped dataset, so it is checked here rather
  // than trusted wherever that predicate is assembled.
  if (config.tenantKey !== undefined) {
    if (config.tenantKey.trim().length === 0) {
      fail(name, 'tenantKey cannot be empty. Omit it entirely for a dataset without tenancy.');
    }
    assertSafeColumn(name, config.tenantKey, 'tenantKey');
  }

  if (config.timeKey !== undefined) {
    if (config.timeKey.trim().length === 0) {
      fail(name, 'timeKey cannot be empty. Omit it entirely for a dataset without a time key.');
    }
    if (!(config.timeKey in (config.dimensions ?? {}))) {
      assertSafeColumn(name, config.timeKey, 'timeKey');
    }
  }

  if (config.timeKeys !== undefined) {
    if (!Array.isArray(config.timeKeys)) {
      fail(name, 'timeKeys must be an array of dimension names or columns.');
    }
    if (config.timeKey === undefined) {
      fail(name, 'timeKeys requires timeKey, the default time axis.');
    }
    if (new Set(config.timeKeys).size !== config.timeKeys.length) {
      fail(name, 'timeKeys must not contain duplicates.');
    }
    for (const timeKey of config.timeKeys) {
      if (typeof timeKey !== 'string' || timeKey.trim().length === 0) {
        fail(name, 'timeKeys entries must be non-empty strings.');
      }
      if (!(timeKey in (config.dimensions ?? {}))) {
        assertSafeColumn(name, timeKey, 'timeKeys');
      }
    }
  }

  // A dataset with no dimensions is not rejected here: the query layer already
  // refuses an empty dataset query, which is the honest place for it — a
  // measure-only model is a legitimate thing to define.
  const dimensions = config.dimensions ?? {};

  // RFC 0033: field SQL may qualify columns only with the dataset's own source.
  const qualifiers = protocolFieldSqlQualifiers(sqlSourceAlias === undefined ? config.source as string : { alias: sqlSourceAlias });
  validateDimensions(name, dimensions, qualifiers);
  validateFilters(name, config.filters, dimensions);
  const measures = config.measures ?? {};
  validateWindowMeasures(name, config.timeKey, measures);
  validateShiftMeasures(name, config.timeKey, measures);
  validateDerivedMeasures(name, measures);
  validateMultiStageMeasures(name, config, measures);
  validateMeasures(name, measures, dimensions, config.filters, qualifiers);
  validateLimits(name, config.limits);
  validateDatasetAgentMetadata(name, config);
}
