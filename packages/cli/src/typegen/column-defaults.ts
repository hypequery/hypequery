/** Column default metadata, written beside the schema so inserts can be typed from it. */

const DEFAULT_KINDS = new Set(['DEFAULT', 'MATERIALIZED', 'ALIAS', 'EPHEMERAL']);

export interface DescribedTable {
  name: string;
  /** Rows of `DESCRIBE TABLE`. */
  columns: Array<Record<string, string>>;
}

/**
 * Renders the `IntrospectedColumnDefaults` interface: per table, the columns
 * ClickHouse can fill itself and how. Tables without such columns are left out.
 */
export function renderColumnDefaults(tables: readonly DescribedTable[]): string {
  let output = `
/**
 * Columns with a default expression, by table.
 * Pass it as the second type argument, createQueryBuilder<IntrospectedSchema, IntrospectedColumnDefaults>(),
 * so inserts can omit DEFAULT columns and can't set MATERIALIZED or ALIAS ones.
 * Needs @hypequery/clickhouse 2.17 or later.
 */
export interface IntrospectedColumnDefaults {`;

  for (const table of tables) {
    const columns = table.columns.filter((column) => DEFAULT_KINDS.has(column.default_type));
    if (columns.length === 0) continue;

    output += `\n  ${table.name}: {`;
    for (const column of columns) {
      output += `\n    '${column.name}': '${column.default_type}';`;
    }
    output += '\n  };';
  }

  return `${output}\n}\n`;
}
