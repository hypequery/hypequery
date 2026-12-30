import type { AnyDatasetInstance } from '../../types.js';
import { assertPublishedName } from '../../utils/published-name.js';
import type { DatasetPublisherNode } from '../node.js';

export class DatasetPublicationFeature {
  constructor(private readonly publisher: {
    getPublicationNode(): DatasetPublisherNode;
  }) {}

  add(
    dataset: AnyDatasetInstance,
    alias: string,
  ): DatasetPublisherNode {
    const node = this.publisher.getPublicationNode();
    assertPublishedName(alias);
    if (node.entries.some(entry => entry.alias === alias)) {
      throw new Error(`Dataset alias "${alias}" is already published.`);
    }
    if (node.entries.some(entry => entry.dataset.name === dataset.name)) {
      throw new Error(`Dataset "${dataset.name}" is already published.`);
    }

    return {
      kind: 'dataset-publisher',
      entries: [
        ...node.entries,
        { alias, dataset },
      ],
    };
  }
}
