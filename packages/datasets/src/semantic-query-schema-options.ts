/** Options for the semantic query schemas. No Zod here: the root entry exports these types. */

import type { DatasetCatalog, DatasetCatalogSource } from './catalog.js';

export interface SemanticQuerySchemaLimits {
  defaultResultSize?: number;
  maxResultSize?: number;
  maxOffset?: number;
  maxDimensions?: number;
  maxMeasures?: number;
  maxFilters?: number;
  maxOrderBy?: number;
}

export interface SemanticQuerySchemaOptions extends SemanticQuerySchemaLimits {
  /** Input field used for time grain. Serve uses `by`; agent tools use `grain`. */
  grainField?: 'by' | 'grain';
  /**
   * Accept `having` conditions on dataset queries. Off by default: enable it
   * only on surfaces that execute through the dataset client. The deployment
   * protocol does not carry post-aggregation conditions yet.
   */
  having?: boolean;
  /**
   * Accept a `timeKey` selection on datasets that declare alternate time axes.
   * Off by default, like `having`: enable it only on surfaces that pass the
   * field through to the dataset client.
   */
  timeKey?: boolean;
  /**
   * Accept `and` / `or` / `not` filter groups beside flat comparisons (RFC
   * 0029). Each comparison keeps its field's operators. Off by default: enable
   * it on surfaces whose executor runs groups rather than flattening them.
   * Turning it on also compacts comparisons into one shape per operator set.
   */
  filterGroups?: boolean;
  /** Accept `inDateRange` relative ranges on time-axis filters (RFC 0029). Off by default. */
  relativeDates?: boolean;
  /** Accept `fill` on dataset queries over a dataset with a time axis (RFC 0029). Off by default. */
  fill?: boolean;
  /**
   * Accept query-scoped `calculations`, `limitBy` and `other` on dataset
   * queries (RFC 0026), and let `orderBy` and `having` name calculation
   * outputs. Off by default: these need an executor that plans them, which on
   * the wire means expression extension 2.
   */
  calculations?: boolean;
  /** Include Serve's opt-in result metadata flag. */
  includeMeta?: boolean;
  /** Require at least one dimension or measure for dataset queries. */
  requireSelection?: boolean;
  /** Validate result limits in the schema. Disable when a consumer clamps them. */
  enforceResultLimit?: boolean;
  /**
   * Datasets that may be queried directly. Defaults to all of them.
   *
   * A dataset outside this list can still be joined to, but is not offered as
   * a `query_dataset` target.
   */
  queryableDatasets?: readonly string[];
}

/** A live local Dataset or an already-normalized catalog from a hosted contract. */
export type SemanticQuerySchemaSource = DatasetCatalogSource | DatasetCatalog;
