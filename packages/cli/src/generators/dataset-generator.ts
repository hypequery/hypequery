/**
 * Dataset Generator
 *
 * Generates dataset DSL code from ClickHouse schema introspection.
 * This reduces quickstart friction by auto-scaffolding dataset definitions.
 */

import fs from 'fs/promises';
import path from 'path';
import type { TypeGenerationClickHouseClient } from '../typegen/index.js';
import { getClickHouseClient } from '../utils/clickhouse-client.js';
import {
  clickHouseDimensionType,
  namedTupleElements,
  type ScaffoldDimensionType,
} from '../utils/clickhouse-dimension-type.js';
import { createFieldNamer } from '../utils/field-namer.js';
import { isTenantKeyCandidateName } from '../utils/tenant-key-candidates.js';
import { aggregateColumnOf, type AggregateColumn } from '../utils/clickhouse-aggregate-column.js';
import {
  parseEngineMetadata,
  sortingKeyColumns,
  type EngineMetadata,
} from '../utils/clickhouse-engine-metadata.js';
import {
  isPreAggregatedFamily,
  mergeMeasurePrefix,
  rowResolutionScaffold,
} from '../utils/engine-dataset-scaffold.js';
import { isReservedSqlWord } from '../utils/sql-reserved-words.js';
import { clickhouseIntrospector } from './introspection/clickhouse.js';
import type {
  IntrospectedColumn,
  IntrospectedForeignKey,
  IntrospectedTable,
  SchemaIntrospector,
} from './introspection/types.js';

export interface DatasetGeneratorOptions {
  outputPath: string;
  includeTables?: string[];
  excludeTables?: string[];
  client?: TypeGenerationClickHouseClient;
  /** The schema to introspect; defaults to ClickHouse over `client` or the environment. */
  introspector?: SchemaIntrospector;
  /**
   * Tenant column the caller has already configured as a trusted runtime tenant
   * scope (for example the `tenant.column` of a scaffolded context-auth API).
   *
   * Only an explicit value here activates `tenantKey`; column-name heuristics
   * never do. Tables that lack the column are reported as warnings instead of
   * being silently left unscoped.
   */
  tenantColumn?: string;
  /** Whether to write the output file. Defaults to true; false renders only. */
  writeOutput?: boolean;
}

export type DatasetGenerationWarning =
  | {
      kind: 'tenant-key-candidate';
      table: string;
      columns: string[];
      message: string;
    }
  | {
      kind: 'tenant-column-missing';
      table: string;
      column: string;
      message: string;
    };

type ColumnInfo = IntrospectedColumn;

/** The column's dimension type: the introspector's, else read from its ClickHouse type. */
function columnDimensionType(column: ColumnInfo): ScaffoldDimensionType | null {
  return column.dimensionType !== undefined ? column.dimensionType : clickHouseDimensionType(column.type);
}

const SQL_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** One generated dimension: a whole column, or one element of a named tuple column. */
interface DimensionField {
  column: ColumnInfo;
  element?: string;
  type: ScaffoldDimensionType;
  name: string;
  /** The natural name another field already holds. */
  renamedFrom?: string;
}

/**
 * Whether a column can be the dataset's timeKey: its values are dates or times.
 */
function isTimestampColumn(column: ColumnInfo): boolean {
  return columnDimensionType(column) === 'timestamp';
}

function isTenantKeyCandidate(column: ColumnInfo): boolean {
  return isTenantKeyCandidateName(column.name);
}

/**
 * Check if a column is numeric and suitable for measures
 */
function isNumericColumn(column: ColumnInfo): boolean {
  return columnDimensionType(column) === 'number';
}

/**
 * Check if a numeric column is more likely an identifier than an additive value.
 */
function isIdentifierColumn(column: ColumnInfo): boolean {
  const originalName = column.name;
  const name = column.name.toLowerCase();

  return (
    name === 'id' ||
    name === 'uuid' ||
    name.endsWith('_id') ||
    originalName.endsWith('Id') ||
    name.includes('uuid') ||
    isTenantKeyCandidate(column)
  );
}

/**
 * Check if a numeric column is a coordinate that should not be summed or averaged.
 */
function isCoordinateColumn(column: ColumnInfo): boolean {
  const name = column.name.toLowerCase();

  return (
    name === 'lat' ||
    name === 'lng' ||
    name === 'lon' ||
    name === 'latitude' ||
    name === 'longitude' ||
    name.endsWith('_lat') ||
    name.endsWith('_lng') ||
    name.endsWith('_lon') ||
    name.endsWith('_latitude') ||
    name.endsWith('_longitude')
  );
}

function isMeasureCandidate(column: ColumnInfo): boolean {
  return isNumericColumn(column) && !isIdentifierColumn(column) && !isCoordinateColumn(column);
}

/**
 * Convert table name to PascalCase for dataset variable name
 */
function tableToPascalCase(tableName: string): string {
  return tableName
    .split('_')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join('');
}

function pascal(name: string): string {
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/**
 * Convert column name to camelCase for field name
 */
function columnToCamelCase(columnName: string): string {
  const parts = columnName.split('_');
  return parts[0] + parts.slice(1).map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join('');
}

/**
 * Generate a human-readable label from a column name
 */
function generateLabel(columnName: string): string {
  return columnName
    .split('_')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

/**
 * Generate dataset definition code for a single table
 */
async function generateDatasetForTable(
  introspector: SchemaIntrospector,
  table: IntrospectedTable,
  exportNames: ReadonlyMap<string, string>,
  foreignKeys: readonly IntrospectedForeignKey[],
  reaches: (from: string, to: string) => boolean,
  tenantColumn?: string,
  engine?: EngineMetadata,
): Promise<{ code: string; warnings: DatasetGenerationWarning[]; usesRelationships: boolean; usesCycleType: boolean }> {
  const tableName = table.name;
  const columns = await introspector.describeTable(table);

  // Determine timeKey (prefer created_at, then any timestamp column)
  const timestampColumns = columns.filter(isTimestampColumn);
  const timeKeyColumn = timestampColumns.find((c) => c.name === 'created_at') || timestampColumns[0];

  // A tenant column is only honoured when the caller configured one explicitly.
  // Column-name matches are reported for review and never become policy.
  const resolvedTenantColumn = tenantColumn
    ? columns.find((column) => column.name === tenantColumn)?.name
    : undefined;
  // Report every match, not just the first — picking the right tenant boundary
  // needs the full set (e.g. both `organization_id` and `customer_id`).
  const tenantCandidates = columns.filter(isTenantKeyCandidate).map((column) => column.name);
  const warnings: DatasetGenerationWarning[] = [];

  if (tenantColumn && !resolvedTenantColumn) {
    warnings.push({
      kind: 'tenant-column-missing',
      table: tableName,
      column: tenantColumn,
      message:
        `Dataset "${tableName}" has no "${tenantColumn}" column, so tenant isolation was not applied. ` +
        'Tenant-scoped requests against it will fail until you set tenantKey to the correct column.',
    });
  }

  if (!resolvedTenantColumn && tenantCandidates.length > 0) {
    const quoted = tenantCandidates.map((name) => `"${name}"`).join(', ');
    warnings.push({
      kind: 'tenant-key-candidate',
      table: tableName,
      columns: tenantCandidates,
      message:
        `Dataset "${tableName}" has ${tenantCandidates.length === 1 ? 'possible tenant key' : 'possible tenant keys'} ${quoted}. ` +
        'Review them and add tenantKey explicitly only after configuring trusted runtime tenant scope.',
    });
  }

  // Generate dimensions. A named tuple becomes one dimension per scalar
  // element; columns no dimension type describes are left out with a note.
  const fields: DimensionField[] = [];
  const skippedColumns: ColumnInfo[] = [];
  for (const column of columns) {
    const dimensionType = columnDimensionType(column);
    if (dimensionType) {
      fields.push({ column, type: dimensionType, name: columnToCamelCase(column.name) });
      continue;
    }
    const elements = SQL_IDENTIFIER.test(column.name) ? namedTupleElements(column.type) : null;
    if (elements?.length) {
      for (const element of elements) {
        fields.push({
          column,
          element: element.name,
          type: element.type,
          name: columnToCamelCase(`${column.name}_${element.name}`),
        });
      }
      continue;
    }
    skippedColumns.push(column);
  }

  // Field names are SQL aliases, so none may shadow a source column another
  // field reads. A column spelled like its field keeps that name, then other
  // columns, then tuple elements; a clash takes a numeric suffix instead.
  const nameField = createFieldNamer(columns.map((column) => column.name));
  const naming = [
    ...fields.filter((field) => !field.element && field.name === field.column.name),
    ...fields.filter((field) => !field.element && field.name !== field.column.name),
    ...fields.filter((field) => field.element),
  ];
  for (const field of naming) {
    const name = nameField(field.name, field.element ? undefined : field.column.name);
    if (name !== field.name) field.renamedFrom = field.name;
    field.name = name;
  }
  const fieldNameByColumn = new Map(
    fields.filter((field) => !field.element).map((field) => [field.column.name, field.name]),
  );

  // Pre-aggregated tables hold partial aggregates per row: AggregateFunction
  // states read with -Merge, SimpleAggregateFunction values with their own
  // function, and no row count. Versioned engines read with FINAL.
  const aggregateColumns = new Map<ColumnInfo, AggregateColumn>();
  for (const column of columns) {
    const aggregate = aggregateColumnOf(column.type);
    if (aggregate) aggregateColumns.set(column, aggregate);
  }
  const preAggregated = isPreAggregatedFamily(engine?.family)
    || [...aggregateColumns.values()].some((aggregate) => aggregate.kind === 'state');
  const rowResolution = rowResolutionScaffold(engine);
  const engineColumns = new Set(rowResolution?.engineColumns ?? []);

  const dimensionLines: string[] = [];
  for (const column of columns) {
    // Aggregate states are measures, noted with the measures below.
    if (aggregateColumns.get(column)?.kind === 'state') continue;
    if (skippedColumns.includes(column)) {
      // ClickHouse can spell a nested type over several lines; keep the note on one comment line.
      const type = column.type.replace(/\s+/g, ' ');
      dimensionLines.push(
        `    // ${column.name} (${type}) is not included: no dimension type describes its values.`
      );
      continue;
    }
    for (const field of fields.filter((candidate) => candidate.column === column)) {
      const label = generateLabel(column.name);
      if (field.renamedFrom) {
        dimensionLines.push(
          `    // ${field.element ? `${column.name}.${field.element}` : column.name} is ${field.name}: ${field.renamedFrom} is taken by another field or column.`
        );
      }
      if (field.element) {
        dimensionLines.push(
          `    ${field.name}: dimension.${field.type}({ sql: "tupleElement(${column.name}, '${field.element}')", ` +
            `dependencies: ['${column.name}'], label: '${label} ${generateLabel(field.element)}' }),`
        );
      } else if (column.name === field.name) {
        // No column option needed when the field is spelled like the column
        dimensionLines.push(`    ${field.name}: dimension.${field.type}({ label: '${label}' }),`);
      } else {
        dimensionLines.push(
          `    ${field.name}: dimension.${field.type}({ column: '${column.name}', label: '${label}' }),`
        );
      }
    }
  }

  // Generate measures for numeric value columns only. IDs and coordinates stay
  // dimensions because summing or averaging them is usually noise.
  // Engine bookkeeping columns (version, sign, is_deleted) are never summed.
  const numericColumns = columns.filter(
    (column) => isMeasureCandidate(column) && !engineColumns.has(column.name),
  );
  const measureLines: string[] = [];
  const countField = fields[0]?.name;

  if (preAggregated) {
    measureLines.push(`    // Each row holds partial aggregates, so a row count is not an event count.`);
    for (const column of columns) {
      const aggregate = aggregateColumns.get(column);
      const label = generateLabel(column.name);
      if (aggregate?.kind === 'state') {
        if (!aggregate.stateFunction || !SQL_IDENTIFIER.test(column.name)) {
          const type = column.type.replace(/\s+/g, ' ');
          measureLines.push(
            `    // ${column.name} (${type}) is not included: no merge measure reads ${aggregate.function} states.`
          );
          continue;
        }
        const prefix = mergeMeasurePrefix(aggregate.stateFunction);
        const name = nameField(`${prefix.name}${pascal(columnToCamelCase(column.name))}`);
        measureLines.push(
          `    ${name}: measure.merge('${aggregate.stateFunction}', '${column.name}', { label: '${prefix.label} ${label}' }),`
        );
        continue;
      }
      const fieldName = fieldNameByColumn.get(column.name);
      if (!fieldName) continue;
      // A declared function wins over name heuristics: a SimpleAggregateFunction
      // column is read with its own function, and a SummingMergeTree's listed
      // columns are summed on merge. Without a list it sums every numeric
      // column outside the sorting key, so only there do names decide. Other
      // plain columns keep an arbitrary row's value; no measure describes them.
      const fn = aggregate?.kind === 'simple'
        ? aggregate.function
        : engine?.family !== 'SummingMergeTree'
          ? undefined
          : engine.summingColumns
            ? engine.summingColumns.includes(column.name) ? 'sum' : undefined
            : numericColumns.includes(column) && !engine.sortingKeyColumns?.includes(column.name) ? 'sum' : undefined;
      if (fn !== 'sum' && fn !== 'min' && fn !== 'max') continue;
      // min and max read any scalar dimension (a latest timestamp); a sum needs numbers.
      if (fn === 'sum' && !isNumericColumn(column)) continue;
      const prefix = fn === 'sum' ? { name: 'total', label: 'Total' } : { name: fn, label: fn === 'min' ? 'Min' : 'Max' };
      measureLines.push(
        `    ${nameField(`${prefix.name}${pascal(fieldName)}`)}: measure.${fn}('${fieldName}', { label: '${prefix.label} ${label}' }),`
      );
    }
  } else if (numericColumns.length > 0) {
    measureLines.push(`    // Count measures`);
    measureLines.push(`    ${nameField('totalCount')}: measure.count('${countField}', { label: 'Total Count' }),`);
    measureLines.push(``);

    for (const column of numericColumns) {
      const fieldName = fieldNameByColumn.get(column.name)!;
      const measureSuffix = fieldName.charAt(0).toUpperCase() + fieldName.slice(1);
      const label = generateLabel(column.name);

      measureLines.push(`    // ${label} measures`);
      measureLines.push(`    ${nameField(`total${measureSuffix}`)}: measure.sum('${fieldName}', { label: 'Total ${label}' }),`);
      measureLines.push(`    ${nameField(`avg${measureSuffix}`)}: measure.avg('${fieldName}', { label: 'Average ${label}' }),`);
      measureLines.push(``);
    }
  } else if (countField) {
    measureLines.push(`    ${nameField('totalCount')}: measure.count('${countField}', { label: 'Total Count' }),`);
  }

  // Build the dataset definition
  const exportName = exportNames.get(tableName) ?? `${tableToPascalCase(tableName)}Dataset`;
  const configLines: string[] = [];

  configLines.push(`  source: '${table.source}',`);

  if (rowResolution) {
    configLines.push(...rowResolution.lines);
  }

  if (timeKeyColumn) {
    configLines.push(`  timeKey: '${timeKeyColumn.name}',`);
  }

  if (resolvedTenantColumn) {
    configLines.push(`  tenantKey: '${resolvedTenantColumn}',`);
  } else if (tenantCandidates.length > 0) {
    const quoted = tenantCandidates.map((name) => `'${name}'`).join(', ');
    configLines.push(
      `  // Possible tenant ${tenantCandidates.length === 1 ? 'key' : 'keys'}: ${quoted}.`,
    );
    configLines.push(`  // Add tenantKey explicitly only after configuring trusted runtime tenant scope.`);
  }

  configLines.push(`  dimensions: {`);
  configLines.push(...dimensionLines);
  configLines.push(`  },`);
  configLines.push(`  measures: {`);
  configLines.push(...measureLines);
  configLines.push(`  },`);

  const relationshipLines = relationshipDefinitions(tableName, columns, foreignKeys, exportNames, reaches);
  if (relationshipLines.length > 0) {
    configLines.push(`  relationships: {`);
    configLines.push(...relationshipLines);
    configLines.push(`  },`);
  }

  return {
    code: `export const ${exportName} = dataset('${tableName}', {
${configLines.join('\n')}
});
`,
    warnings,
    usesRelationships: relationshipLines.length > 0,
    usesCycleType: relationshipLines.some((line) => line.includes(CYCLE_TARGET_TYPE)),
  };
}

/**
 * The return type written on a relationship target that leads back to its own
 * dataset (a self-reference such as `employees.manager_id`, or mutual keys):
 * without it, strict TypeScript can't infer a type that depends on itself.
 */
const CYCLE_TARGET_TYPE = 'AnyDatasetInstance';

/**
 * Unique export names (`BillingInvoicesDataset`) for dataset names, in order.
 * Distinct names can share a PascalCase form (`billing_invoices` and
 * `billing__invoices`); later ones take a number.
 */
function uniqueExportNames(names: readonly string[]): Map<string, string> {
  const used = new Set<string>();
  const exports = new Map<string, string>();
  for (const name of names) {
    const base = tableToPascalCase(name);
    let candidate = `${base}Dataset`;
    for (let suffix = 2; used.has(candidate); suffix += 1) candidate = `${base}${suffix}Dataset`;
    used.add(candidate);
    exports.set(name, candidate);
  }
  return exports;
}

/** Whether a chain of foreign keys leads from table *from* to table *to*. */
function foreignKeyReach(foreignKeys: ReadonlyMap<string, readonly IntrospectedForeignKey[]>) {
  return (from: string, to: string): boolean => {
    const seen = new Set<string>();
    const stack = [from];
    while (stack.length > 0) {
      const table = stack.pop()!;
      for (const key of foreignKeys.get(table) ?? []) {
        if (key.target === to) return true;
        if (!seen.has(key.target)) {
          seen.add(key.target);
          stack.push(key.target);
        }
      }
    }
    return false;
  };
}

/**
 * `belongsTo` relationships from single-column foreign keys. A relationship is
 * named for its key column without the `_id`/`Id` suffix (`customer_id` →
 * `customer`), falling back to the target dataset when that name is taken.
 * A reserved SQL word gets a `Ref` suffix (`order_id` → `orderRef`): the name
 * is the join's alias. Keys are physical columns on both sides.
 */
function relationshipDefinitions(
  tableName: string,
  columns: readonly ColumnInfo[],
  foreignKeys: readonly IntrospectedForeignKey[],
  exportNames: ReadonlyMap<string, string>,
  reaches: (from: string, to: string) => boolean,
): string[] {
  const taken = new Set(columns.map((column) => columnToCamelCase(column.name)));
  const lines: string[] = [];
  for (const key of foreignKeys) {
    const target = exportNames.get(key.target);
    if (!target) continue;
    const stem = key.column.replace(/(_id|Id)$/, '');
    const safe = (candidate: string) => (isReservedSqlWord(candidate) ? `${candidate}Ref` : candidate);
    let name = safe(columnToCamelCase(stem === key.column ? `${key.column}_ref` : stem));
    if (!name || taken.has(name)) name = safe(columnToCamelCase(key.target));
    if (taken.has(name)) continue;
    taken.add(name);
    // A target that leads back here is typed explicitly, or its type is circular.
    const cyclic = key.target === tableName || reaches(key.target, tableName);
    const targetFn = cyclic ? `(): ${CYCLE_TARGET_TYPE} => ${target}` : `() => ${target}`;
    lines.push(`    ${name}: belongsTo(${targetFn}, { from: '${key.column}', to: '${key.targetColumn}' }),`);
  }
  return lines;
}

/**
 * Each table's engine in the current database, which decides whether its rows
 * need FINAL or hold partial aggregates. Tables are scaffolded as plain
 * MergeTree when the engines can't be read.
 */
async function readTableEngines(client: TypeGenerationClickHouseClient): Promise<Map<string, EngineMetadata>> {
  try {
    const result = await client.query({
      query: 'SELECT name, engine, engine_full, sorting_key FROM system.tables WHERE database = currentDatabase()',
      format: 'JSONEachRow',
    });
    const rows = await result.json() as unknown as Array<{
      name: string;
      engine: string;
      engine_full: string;
      sorting_key: string;
    }>;
    return new Map(rows.map((row) => [row.name, {
      ...parseEngineMetadata(row.engine, row.engine_full),
      sortingKeyColumns: sortingKeyColumns(row.sorting_key ?? ''),
    }]));
  } catch {
    return new Map();
  }
}

/**
 * Generate dataset definitions from a database schema (ClickHouse unless an
 * introspector for another engine is passed).
 */
export async function generateDatasets(options: DatasetGeneratorOptions) {
  const client = options.introspector ? undefined : options.client ?? getClickHouseClient();
  const introspector = options.introspector ?? clickhouseIntrospector(client!);

  // Get all tables
  let tables = await introspector.listTables();

  // Filter tables
  if (options.includeTables && options.includeTables.length > 0) {
    tables = tables.filter((table) => options.includeTables!.includes(table.name));
  }

  if (options.excludeTables && options.excludeTables.length > 0) {
    tables = tables.filter((table) => !options.excludeTables!.includes(table.name));
  }

  if (tables.length === 0) {
    throw new Error('No tables found matching the specified criteria');
  }

  // Table engines (FINAL, partial aggregates) are a ClickHouse notion.
  const engines = client ? await readTableEngines(client) : new Map<string, EngineMetadata>();

  // Generate dataset definitions
  const datasetDefinitions: string[] = [];
  const warnings: DatasetGenerationWarning[] = [];
  const exportNames = uniqueExportNames(tables.map((table) => table.name));
  const foreignKeys: Map<string, IntrospectedForeignKey[]> = introspector.foreignKeys
    ? await introspector.foreignKeys(tables)
    : new Map();
  const reaches = foreignKeyReach(foreignKeys);
  let usesRelationships = false;
  let usesCycleType = false;

  for (const table of tables) {
    const generated = await generateDatasetForTable(
      introspector, table, exportNames, foreignKeys.get(table.name) ?? [], reaches, options.tenantColumn, engines.get(table.name),
    );
    datasetDefinitions.push(generated.code);
    warnings.push(...generated.warnings);
    usesRelationships ||= generated.usesRelationships;
    usesCycleType ||= generated.usesCycleType;
  }

  // Build the complete output file
  const imports = [
    ...(usesCycleType ? [`type ${CYCLE_TARGET_TYPE}`] : []),
    ...(usesRelationships ? ['belongsTo'] : []),
    'dataset', 'dimension', 'measure',
  ].join(', ');
  const header = `// Generated by @hypequery/cli
// This file defines dataset definitions based on your ${introspector.engine} database schema

import { ${imports} } from '@hypequery/datasets';

`;

  const footer = `
// Export all datasets as a registry
export const datasets = {
${tables.map((table) => `  ${table.name}: ${exportNames.get(table.name)},`).join('\n')}
};
`;

  const output = header + datasetDefinitions.join('\n') + footer;

  if (options.writeOutput !== false) {
    // Ensure output directory exists
    const outputDir = path.dirname(path.resolve(options.outputPath));
    await fs.mkdir(outputDir, { recursive: true });

    // Write the file
    await fs.writeFile(path.resolve(options.outputPath), output);
  }

  // Returned so the CLI can report what it actually generated, and print an
  // example that matches the file rather than a hardcoded placeholder.
  return {
    tables: tables.map((table) => table.name),
    exports: tables.map((table) => ({
      table: table.name,
      exportName: exportNames.get(table.name)!,
    })),
    warnings,
    contents: output,
  };
}
