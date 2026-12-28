/** What `hypequery generate` records about a table, beyond its columns. */
export interface TableMetadata {
  /** Table engine, such as `MergeTree` or `ReplacingMergeTree`. */
  readonly engine: string;
}

/** Table metadata by table name: the `tables` export of the generated schema file. */
export type TableMetadataMap = Readonly<Record<string, TableMetadata>>;
