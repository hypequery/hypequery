/**
 * How a measure's fixed filter names its field.
 *
 * A filter's `field` is first looked up as a declared filter alias, whose
 * `field` it then reads; only a name that is not a declared alias is taken as
 * written. A dotted alias such as `"customer.status"` may map to a local
 * dimension, so the alias must be resolved before the name is treated as a
 * `<relationship>.<field>` path.
 */

import type { AnyDatasetInstance, SemanticFilterDefinition } from '../types.js';

export interface ResolvedMeasureFilterField {
  /** The declared filter the name refers to, when it is an alias. */
  definition?: SemanticFilterDefinition;
  /** The field the filter reads: the alias's target, or the name as written. */
  field: string;
}

export function resolveMeasureFilterField(ds: AnyDatasetInstance, name: string): ResolvedMeasureFilterField {
  const filters = ds.filters ?? {};
  if (!Object.hasOwn(filters, name)) return { field: name };
  const definition = filters[name] as SemanticFilterDefinition;
  return { definition, field: definition.field };
}
