import type { AnyDatasetInstance } from '../types.js';

export function isDatasetInstance(target: unknown): target is AnyDatasetInstance {
  return !!target && typeof target === 'object' && '__type' in target && target.__type === 'dataset';
}

/** Refuses anything but a dataset, naming the removal for a metric ref passed from plain JavaScript. */
export function assertDatasetTarget(target: unknown): asserts target is AnyDatasetInstance {
  if (isDatasetInstance(target)) return;
  throw new Error(
    'Expected a dataset() instance. Standalone metrics were removed in @hypequery/datasets 1.0: '
      + "put the calculation in the dataset's `measures` and query the dataset.",
  );
}
