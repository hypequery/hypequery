import type {
  ClickHouseJsSafeInteger,
  ClickHouseJsUnsafeInteger,
  ClickHouseFloat,
  ClickHouseDecimal,
  ClickHouseDateTime,
  ClickHouseString,
  ClickHouseJson,
  ClickHouseEnum,
  ClickHouseBoolean,
  ClickHouseType,
} from './clickhouse-types.js';
import type {
  AreAllTuplePartsNamed,
  ParseNamedTupleFields,
  ParseTopLevelArgs,
} from './type-helpers.js';
import type { ColumnType } from './schema.js';
import type { Simplify } from '../core/types/type-helpers.js';

type Add1<T extends number> = T extends 0 ? 1 : T extends 1 ? 2 : T extends 2 ? 3 : T extends 3 ? 4 : 5;

export type InsertJsonValue =
  | string
  | number
  | boolean
  | null
  | InsertJsonValue[]
  | { [key: string]: InsertJsonValue };

/**
 * Widened value type accepted when inserting into a column of ClickHouse type `T`.
 *
 * Mirrors the structure of `InferClickHouseType` (the read side) but accepts a
 * wider set of inputs where the JSONEachRow insert path tolerates them:
 * - DateTime columns accept `string | Date | number`
 * - Date/Date32 columns accept `string` only ('YYYY-MM-DD'): the JSONEachRow
 *   Date parser is strict and rejects anything after the date part, and
 *   `date_time_input_format: 'best_effort'` does not apply to Date columns
 *   (verified against a live server)
 * - 64-bit and larger integers accept `string | number | bigint`
 * - Decimals accept `number | string`
 * - Enums accept the name or the numeric value
 *
 * `Date` and `bigint` values are normalized before reaching the ClickHouse client
 * (see `normalizeInsertRows`), since `JSON.stringify` throws on `bigint`.
 */
// The [ClickHouseType] extends [T] guard collapses non-concrete schemas
// (e.g. Record<string, ColumnType>) to `unknown` instead of distributing the
// full ClickHouse type union, which would blow past tsc's declaration
// serialization limit for callers that don't pass a schema generic.
export type InsertValue<T extends string, Depth extends number = 0> =
  [ClickHouseType] extends [T] ? unknown : InsertValueOf<T, Depth>;

type InsertValueOf<T extends string, Depth extends number> =
  Depth extends 5
  ? unknown
  : T extends ClickHouseJsSafeInteger ? number
  : T extends ClickHouseJsUnsafeInteger ? string | number | bigint
  : T extends ClickHouseFloat ? number
  : T extends ClickHouseDecimal ? number | string
  : T extends 'Date' | 'Date32' ? string
  : T extends ClickHouseDateTime ? string | Date | number
  : T extends ClickHouseString ? string
  : T extends ClickHouseJson ? InsertJsonValue
  : T extends ClickHouseEnum ? string | number
  : T extends ClickHouseBoolean ? boolean
  : T extends `Array(${infer U})`
  ? U extends ClickHouseType
  ? Array<InsertValue<U, Add1<Depth>>>
  : unknown[]
  : T extends `Tuple(${infer U})`
  ? ParseTopLevelArgs<U> extends infer Parts extends string[]
    ? AreAllTuplePartsNamed<Parts> extends true
      ? ParseNamedTupleFields<Parts> extends infer Fields extends Record<string, string>
        ? { [K in keyof Fields]: InsertValue<Fields[K] & ClickHouseType, Add1<Depth>> }
        : never
      : { [K in keyof Parts]: InsertValue<Parts[K] & ClickHouseType, Add1<Depth>> }
    : unknown[]
  : T extends `Nullable(${infer U})`
  ? U extends ClickHouseType
  ? InsertValue<U, Add1<Depth>> | null
  : unknown | null
  : T extends `LowCardinality(${infer U})`
  ? U extends ClickHouseType
    ? InsertValue<U, Add1<Depth>>
    : unknown
  : T extends `Map(${string}, ${infer V})`
  ? V extends ClickHouseType
  ? Record<string, InsertValue<V, Add1<Depth>>>
  : Record<string, unknown>
  : unknown;

type IsNullableColumn<T extends string> =
  T extends `Nullable(${string})` ? true
  : T extends `LowCardinality(Nullable(${string}))` ? true
  : false;

/** How ClickHouse fills a column, as `DESCRIBE TABLE` reports it in `default_type`. */
export type ColumnDefaultKind = 'DEFAULT' | 'MATERIALIZED' | 'ALIAS' | 'EPHEMERAL';

/** The columns of one table that have a default expression. */
export type TableColumnDefaults = Record<string, ColumnDefaultKind>;

/**
 * Per table, the columns that have a default expression. `hypequery generate`
 * writes this as `IntrospectedColumnDefaults`; pass it as the second type
 * argument of `createQueryBuilder`.
 */
export type ColumnDefaults<Schema> = {
  [Table in keyof Schema]?: { [Column in keyof Schema[Table]]?: ColumnDefaultKind };
};

/** One table's entry in a {@link ColumnDefaults} map; `{}` when it has none. */
export type DefaultsForTable<Defaults, Table extends PropertyKey> =
  Table extends keyof Defaults ? NonNullable<Defaults[Table]> : {};

type ColumnsOfKind<Defaults, Kind extends ColumnDefaultKind> = {
  [K in keyof Defaults]-?: Defaults[K] extends Kind ? K : never;
}[keyof Defaults];

/** Columns an insert may name. ClickHouse computes `MATERIALIZED` and `ALIAS` columns itself. */
export type InsertableColumn<Columns, Defaults = {}> =
  Exclude<keyof Columns, ColumnsOfKind<Defaults, 'MATERIALIZED' | 'ALIAS'>>;

type IsOptionalColumn<Type extends string, Column, Defaults> =
  Column extends ColumnsOfKind<Defaults, 'DEFAULT' | 'EPHEMERAL'> ? true : IsNullableColumn<Type>;

type NullIfNullable<Type extends string> = IsNullableColumn<Type> extends true ? null : never;

/**
 * Row shape required when inserting into a chosen subset of a table's columns.
 * `Nullable(...)` columns, and columns `Defaults` lists as `DEFAULT` or
 * `EPHEMERAL`, are optional; every other selected column is required.
 */
export type InsertRowForColumns<
  Columns extends Record<string, ColumnType>,
  Keys extends keyof Columns,
  Defaults = {}
> = Simplify<
  { [K in Keys as IsOptionalColumn<Columns[K] & string, K, Defaults> extends true ? never : K]: InsertValue<Columns[K] & string> } &
  { [K in Keys as IsOptionalColumn<Columns[K] & string, K, Defaults> extends true ? K : never]?: InsertValue<Columns[K] & string> | NullIfNullable<Columns[K] & string> }
>;

/** Columns a plain insert must not set: ClickHouse computes them or ignores the value. */
type NonInsertedColumn<Columns, Defaults> =
  Extract<keyof Columns, ColumnsOfKind<Defaults, 'MATERIALIZED' | 'ALIAS' | 'EPHEMERAL'>>;

/**
 * The full-width row shape required by `InsertBuilder.values()` for a table.
 * `Nullable(...)` and `DEFAULT` columns are optional; every other column is
 * required. `MATERIALIZED` and `ALIAS` columns can't be set, and neither can
 * `EPHEMERAL` ones: ClickHouse ignores their values unless the insert names the
 * column, which `InsertBuilder.columns()` does. They are `?: never` rather than
 * omitted, so a row held in a variable is checked too.
 */
export type InsertRow<Columns extends Record<string, ColumnType>, Defaults = {}> = Simplify<
  InsertRowForColumns<Columns, Exclude<keyof Columns, NonInsertedColumn<Columns, Defaults>>, Defaults> &
  { [K in NonInsertedColumn<Columns, Defaults>]?: never }
>;
