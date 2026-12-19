import type { PostgresFilterOperator, PostgresSelectNode } from '../types.js';
import { updateSelectNode } from '../query-node.js';

const OPERATORS = new Set<string>(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'in', 'notIn', 'like', 'notLike', 'between', 'isNull', 'isNotNull']);

export function isPostgresFilterOperator(operator: string): operator is PostgresFilterOperator {
  return OPERATORS.has(operator);
}

/** WHERE predicates; values are always bound. */
export class FilteringFeature {
  constructor(private readonly node: () => PostgresSelectNode) {}

  group(conditions: PostgresSelectNode['where'], or: boolean): PostgresSelectNode {
    const node = this.node();
    if (!conditions.length) throw new Error('Return a builder with predicates from the filter group.');
    return updateSelectNode(node, { where: [...node.where, { kind: 'group', conditions, or }] });
  }

  orWhere(column: string, operator: string, value: unknown): PostgresSelectNode {
    if (!isPostgresFilterOperator(operator)) throw new Error(`Unsupported filter operator: ${operator}`);
    const node = this.node();
    return updateSelectNode(node, { where: [...node.where, { kind: 'condition', column, operator, value, or: true }] });
  }

  where(column: string, operator: string, value: unknown, convert?: (placeholder: string) => string): PostgresSelectNode {
    if (!isPostgresFilterOperator(operator)) throw new Error(`Unsupported filter operator: ${operator}`);
    const node = this.node();
    return updateSelectNode(node, {
      where: [...node.where, { kind: 'condition', column, operator, value, ...(convert ? { convert } : {}) }],
    });
  }
}
