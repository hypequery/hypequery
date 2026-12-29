/** What `hypequery generate` records about a table, beyond its columns. */
export interface TableMetadata {
  /** Table engine, such as `MergeTree` or `ReplacingMergeTree`. */
  readonly engine: string;
  /** The table's `ORDER BY` expression. Absent without one, or when it can't be checked against a query. */
  readonly sortingKey?: string;
  /**
   * Every column a filter could use to skip data: those the sorting key, the
   * partition key and the skipping indexes read, and `ALIAS` columns.
   */
  readonly indexColumns?: readonly string[];
}

/** Table metadata by table name: the `tables` export of the generated schema file. */
export type TableMetadataMap = Readonly<Record<string, TableMetadata>>;
