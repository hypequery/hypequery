import type { ProtocolClientContract, ProtocolClientEndpoint } from '@hypequery/protocol';

const GENERIC_DESCRIPTION = 'Authorized client endpoints.';

/**
 * The endpoints offered as tools. An older server's contract can still hold
 * metric endpoints; MCP no longer has a tool for them, so they are left out.
 */
function datasetEndpoints(contract: ProtocolClientContract): ProtocolClientEndpoint[] {
  return contract.endpoints.filter(endpoint => endpoint.kind === 'dataset');
}

export function clientDatasetNames(contract: ProtocolClientContract): string[] {
  return [...new Set(datasetEndpoints(contract).map(endpoint => endpoint.dataset))].sort();
}

/** Group text from the first endpoint that has it (id order). */
function groupText(endpoints: readonly ProtocolClientEndpoint[], key: 'label' | 'description'): string | undefined {
  return endpoints.find(endpoint => endpoint.annotations?.[key] !== undefined)?.annotations?.[key];
}

/** Preserve endpoint-specific permissions instead of merging them into a synthetic dataset. */
export function clientDatasetProfile(contract: ProtocolClientContract, dataset: string): Record<string, unknown> {
  const endpoints = datasetEndpoints(contract).filter(endpoint => endpoint.dataset === dataset);
  const label = groupText(endpoints, 'label'), description = groupText(endpoints, 'description');
  return {
    name: dataset, ...(label === undefined ? {} : { label }), ...(description === undefined ? {} : { description }),
    endpoints: endpoints.map(({ path: _path, schemaHash: _hash, ...profile }) => profile),
  };
}

export function clientDatasetList(contract: ProtocolClientContract): Record<string, unknown> {
  const datasets = clientDatasetNames(contract).map(name => {
    const endpoints = datasetEndpoints(contract).filter(endpoint => endpoint.dataset === name);
    const label = groupText(endpoints, 'label');
    return {
      name, ...(label === undefined ? {} : { label }),
      description: groupText(endpoints, 'description') ?? GENERIC_DESCRIPTION,
        dimensionCount: new Set(endpoints.flatMap(endpoint => Object.keys(endpoint.dimensions))).size,
      measureCount: new Set(endpoints.flatMap(endpoint => Object.keys(endpoint.measures))).size,
    };
  });
  return { datasets, total: datasets.length };
}
