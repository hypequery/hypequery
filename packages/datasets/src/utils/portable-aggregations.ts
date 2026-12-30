/**
 * Aggregations that the published deployment contract can carry.
 *
 * `approxCountDistinct` is an expression extension 2 and deployment contract 3
 * feature (RFC 0015). A deployment carries it as a contract 3 measure; the
 * standalone dataset contract stays on contract 2 and refuses it with an error
 * naming it.
 */

import type { ProtocolDatasetMeasureV3 } from '@hypequery/protocol';
import type { AggregationType } from '../types.js';

function refuseApproximate(
  aggregation: AggregationType,
  owner: string,
): asserts aggregation is Exclude<AggregationType, 'approxCountDistinct'> {
  if (aggregation === 'approxCountDistinct') {
    throw new Error(
      `${owner} uses approxCountDistinct, which cannot be published here: approximate aggregations ` +
      'need deployment contract 3 (RFC 0015). Publish it as a dataset measure, or use countDistinct here.',
    );
  }
}

/**
 * A dataset measure's aggregation as the contract carries it; otherwise throws
 * naming `owner`. Contract 3 carries `approxCountDistinct`; contract 2 does not.
 */
export function requirePublishableMeasureAggregation(
  aggregation: AggregationType,
  owner: string,
  contractVersion: 2 | 3 = 2,
): ProtocolDatasetMeasureV3['aggregation'] {
  if (contractVersion === 2) refuseApproximate(aggregation, owner);
  return aggregation as ProtocolDatasetMeasureV3['aggregation'];
}
