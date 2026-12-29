import type { ClickHouseSettings } from './clickhouse-settings.js';
import { FilterOperator } from "./filters.js";

export interface QueryConfig<_T, _Schema> {
  select?: SelectionNode[];
  from?: SourceNode;
  arrayJoins?: ArrayJoinNode[];
  prewhere?: ExprNode;
  where?: ExprNode;
  groupBy?: GroupByItemNode[];
  withTotals?: boolean;
  having?: HavingNode[];
  limitBy?: LimitByNode;
  limit?: number;
  offset?: number;
  distinct?: boolean;
  orderBy?: OrderByItemNode[];
  joins?: JoinNode[];
  ctes?: CteNode[];
  /**
   * Renders the `WITH` clause as `WITH RECURSIVE`. `RECURSIVE` is a property of
   * the clause rather than of a single entry, so one recursive CTE marks the
   * whole list — the same rule SQL itself uses.
   */
  recursiveCtes?: boolean;
  unionQueries?: string[];
  settings?: ClickHouseSettings;
}

export type { ColumnType, TableSchema, DatabaseSchema, TableRecord, InferColumnType, TableColumn } from './schema.js';

export type WhereExpression = string;
export type GroupByExpression<T> = keyof T | Array<keyof T>;

export type OrderDirection = 'ASC' | 'DESC';

export interface CompiledQuery {
  query: string;
  parameters: unknown[];
}

export interface SelectionNode {
  kind: 'selection';
  selection: string;
  isAggregate?: boolean;
}

export interface ValueNode {
  kind: 'value';
  value: unknown;
}

export type ConditionValueNode =
  | ValueNode
  | ValueNode[]
  | ValueNode[][]
  | [ValueNode, ValueNode]
  | string;

export interface ConditionExprNode {
  kind: 'condition';
  column: string;
  operator: FilterOperator;
  value: ConditionValueNode;
}

export interface RawExprNode {
  kind: 'raw';
  expression: string;
  parameters: ValueNode[];
}

export interface LogicalExprNode {
  kind: 'logical';
  operator: 'AND' | 'OR';
  conditions: ExprNode[];
}

export interface SequenceExprNode {
  kind: 'sequence';
  items: Array<{
    conjunction?: 'AND' | 'OR';
    expression: ExprNode;
  }>;
}

export interface GroupExprNode {
  kind: 'group';
  expression?: ExprNode;
}

export type ExprNode = ConditionExprNode | RawExprNode | LogicalExprNode | SequenceExprNode | GroupExprNode;

export interface TableSourceNode {
  kind: 'table';
  name: string;
  final?: boolean;
  /** Set by `allowDuplicates()`: reading without `FINAL` is intended. Never rendered. */
  allowDuplicates?: boolean;
  /** Set by `allowFullScan()`: filters that can't use the sorting key are intended. Never rendered. */
  allowFullScan?: boolean;
  /**
   * The name resolves to a CTE declared on this query rather than to a table.
   * It renders identically, but table-only modifiers (`FINAL`, `PREWHERE`) do
   * not apply to it.
   */
  cte?: boolean;
}

export interface SubquerySourceNode {
  kind: 'subquery';
  query: SelectQueryNode<any, any>;
}

export type SourceNode = TableSourceNode | SubquerySourceNode;

export interface GroupByItemNode {
  kind: 'group-by-item';
  expression: string;
}

export interface ArrayJoinNode {
  kind: 'array-join';
  type: 'ARRAY' | 'LEFT ARRAY';
  expression: string;
}

export interface HavingNode {
  kind: 'having';
  expression: string;
  parameters?: ValueNode[];
}

export type JoinType = 'INNER' | 'LEFT' | 'LEFT ANY' | 'RIGHT' | 'FULL';

export interface JoinConditionInput {
  column: string;
  operator: FilterOperator;
  value: unknown;
}

export interface JoinKeyNode {
  leftColumn: string;
  rightColumn: string;
}

export interface JoinNode {
  kind: 'join';
  type: JoinType;
  table: string;
  leftColumn: string;
  leftSource?: string;
  rightColumn: string;
  /** Additional equality keys, combined with the first pair using AND. */
  additionalKeys?: JoinKeyNode[];
  alias?: string;
  on?: ExprNode;
}

export interface OrderByItemNode {
  kind: 'order-by-item';
  column: string;
  direction: OrderDirection;
}

export interface LimitByNode {
  kind: 'limit-by';
  limit: number;
  by: string[];
}

export interface CteNode {
  kind: 'cte';
  /**
   * The entry as a single rendered fragment, with any parameter values already
   * substituted. Kept as the canonical field so consumers reading it keep
   * working; compilation prefers `name`/`body` when they are present.
   */
  expression: string;
  /** CTE alias. Present for named CTEs, absent for `withScalar` entries. */
  name?: string;
  /**
   * The CTE body with `?` placeholders left in place, so its values can stay
   * bound instead of being escaped into `expression`.
   */
  body?: string;
  /** Values for the placeholders in `body`, in order. */
  parameters?: unknown[];
}

/**
 * A raw CTE body with its values kept out of the SQL text. Placeholders use
 * ClickHouse's `{name:Type}` form and are matched by name against `parameters`.
 *
 * Required for a recursive CTE, whose recursive term references an alias that
 * no builder can express; ordinary CTEs are better written as a builder.
 */
export interface RawCteBody {
  /** The CTE body, with `{name:Type}` placeholders for its values. */
  sql: string;
  /** Values for those placeholders, keyed by placeholder name. */
  parameters?: Record<string, unknown>;
}

export interface SelectQueryNode<T, Schema> extends QueryConfig<T, Schema> {
  kind: 'select-query';
}

export interface InsertQueryNode {
  kind: 'insert-query';
  rows: Record<string, unknown>[];
  columns?: string[];
  settings?: ClickHouseSettings;
}

export type AggregationType<T, Aggregations, Column, A extends string, Suffix extends string, HasSelect extends boolean> =
  HasSelect extends true
  ? { [K in keyof T | A]: K extends keyof T ? T[K] : string }
  : Aggregations extends Record<string, string>
  ? Aggregations & Record<A extends undefined ? `${Column & string}_${Suffix}` : A, string>
  : Record<A extends undefined ? `${Column & string}_${Suffix}` : A, string>;
