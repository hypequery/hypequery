import type { PostgresFilterOperator, PostgresSelectNode, WhereNode } from '../types.js';
import { updateSelectNode } from '../query-node.js';

const OPERATORS = new Set<string>(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'in', 'notIn', 'like', 'notLike', 'between', 'isNull', 'isNotNull']);

export function isPostgresFilterOperator(operator: string): operator is PostgresFilterOperator {
  return OPERATORS.has(operator);
}

/** WHERE predicates; values are always bound. */
export class FilteringFeature {
  constructor(private readonly node: () => PostgresSelectNode) {}

  where(column: string, operator: string, value: unknown, convert?: (placeholder: string) => string): PostgresSelectNode {
    if (!isPostgresFilterOperator(operator)) throw new Error(`Unsupported filter operator: ${operator}`);
    const node = this.node();
    return updateSelectNode(node, {
      where: [...node.where, { kind: 'condition', column, operator, value, ...(convert ? { convert } : {}) }],
    });
  }

  /** OR a predicate onto the item before it. */
  orWhere(column: string, operator: string, value: unknown): PostgresSelectNode {
    if (!isPostgresFilterOperator(operator)) throw new Error(`Unsupported filter operator: ${operator}`);
    const node = this.node();
    return updateSelectNode(node, { where: [...node.where, { kind: 'condition', column, operator, value, or: true }] });
  }

  /** Append *conditions* as one parenthesised item, ANDed or (with `or`) ORed onto the item before it. */
  group(conditions: readonly WhereNode[], or: boolean): PostgresSelectNode {
    const node = this.node();
    if (conditions.length === 0) return node;
    return updateSelectNode(node, { where: [...node.where, { kind: 'group', conditions, ...(or ? { or: true } : {}) }] });
  }
}
