import assert from 'node:assert/strict';
import { test } from 'node:test';
import { estimateCloudCost } from './utils/cloud-cost';

test('monthly estimate matches the worked examples across replicas', () => {
  assert.equal(estimateCloudCost('Scale', 8, 730, 0.5)?.total.toFixed(2), '1755.89');
  assert.equal(estimateCloudCost('Scale', 8, 176, 0.5)?.total.toFixed(2), '432.94');
  assert.equal(estimateCloudCost('Basic', 1, 730, 0)?.total.toFixed(2), '159.21');
  assert.equal(estimateCloudCost('Enterprise', 4, 0, 1)?.total, 25.30);
});

test('rejects invalid quantities and workloads above the Basic limits', () => {
  for (const units of [0, NaN, Infinity, -1]) assert.equal(estimateCloudCost('Scale', units, 100, 1), null);
  assert.equal(estimateCloudCost('Scale', 8, 745, 1), null);
  assert.equal(estimateCloudCost('Basic', 2, 730, 1), null);
  assert.equal(estimateCloudCost('Basic', 1, 730, 2), null);
  assert.equal(estimateCloudCost('Enterprise', 4, 730, -1), null);
});
