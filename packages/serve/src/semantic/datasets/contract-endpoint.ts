/**
 * Serve integration for the semantic contract: assembles the contract source
 * from registered datasets and exposes it as a cached GET endpoint.
 *
 * The public contract is an allowlisted logical projection of the semantic layer
 * (dimensions, measures, filters, relationships, tenant/time policy).
 * It is the shared source consumed by snapshots, CI validation, docs, and
 * codegen. The serialized document is cached after the first request since the
 * registered datasets do not change at runtime.
 */

import { z } from 'zod';
import type { DatasetCatalogSource, SemanticContract } from '@hypequery/datasets';
import type { AuthContext, DatasetsConfig, ServeEndpoint } from '../../types.js';
import { resolveDatasetEntry } from './utils/dataset-entry.js';
import { publicSemanticContract } from './utils/public-contract.js';

/**
 * Builds the `serializeSemanticContract` input from the registered datasets.
 */
export function buildSemanticContractSource(
  datasets: DatasetsConfig<any>,
): Record<string, DatasetCatalogSource> {
  const source: Record<string, DatasetCatalogSource> = {};
  for (const [name, entry] of Object.entries(datasets)) {
    const ds = resolveDatasetEntry(entry).dataset;
    // The registration name is the addressable dataset name on this transport.
    source[name] = { ...ds, name };
  }
  return source;
}

export function createSemanticContractEndpoint(
  path: string,
  getContract: () => SemanticContract,
): ServeEndpoint<any, any, Record<string, unknown>, AuthContext> {
  let cached: SemanticContract | null = null;
  return {
    key: '__hypequery_semantic_contract__',
    tenantIndependent: true,
    method: 'GET',
    inputSchema: undefined,
    outputSchema: z.any(),
    handler: async () => {
      if (!cached) {
        cached = getContract();
      }
      return publicSemanticContract(cached);
    },
    query: undefined,
    middlewares: [],
    auth: null,
    metadata: {
      path,
      method: 'GET',
      name: 'Semantic contract',
      summary: 'Semantic contract',
      description:
        'Stable, hashed JSON contract for the registered semantic datasets. ' +
        'Use it for snapshots, CI validation, docs, and codegen.',
      tags: ['datasets'],
      requiresAuth: false,
      deprecated: false,
      visibility: 'public',
    },
    cacheTtlMs: null,
  } satisfies ServeEndpoint<any, any, Record<string, unknown>, AuthContext>;
}
