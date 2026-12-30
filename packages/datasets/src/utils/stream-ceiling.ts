import type { AnyDatasetInstance } from '../types.js';

/**
 * *dataset* as a stream sees it: `limits.maxStreamRows`, when set, is its
 * result ceiling. Every validator and planner reads the ceiling from
 * `limits.maxResultSize`, so a view keeps one code path for pages and streams.
 */
export function datasetForStream<TDataset extends AnyDatasetInstance>(dataset: TDataset): TDataset {
  const ceiling = dataset.limits?.maxStreamRows;
  if (ceiling === undefined) return dataset;
  return { ...dataset, limits: { ...dataset.limits, maxResultSize: ceiling } };
}
