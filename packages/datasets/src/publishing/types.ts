import type { AnyDatasetInstance } from '../types.js';

export type PublishedDataset<
  TDataset extends AnyDatasetInstance = AnyDatasetInstance,
  TAlias extends string = TDataset['name'],
> = Omit<TDataset, 'name'> & {
  readonly name: TAlias;
};

export type PublishedDatasetRegistry = Readonly<
  Record<string, PublishedDataset<AnyDatasetInstance, string>>
>;

export interface PublishDatasetOptions<TAlias extends string | undefined = undefined> {
  /** Public registry name. Defaults to `dataset.name`. */
  readonly alias?: TAlias;
}

export interface DatasetPublisherState<
  TRegistry extends PublishedDatasetRegistry = {},
> {
  readonly registry: TRegistry;
}

export type AnyDatasetPublisherState = DatasetPublisherState<PublishedDatasetRegistry>;

export type PublishedAlias<
  TDataset extends AnyDatasetInstance,
  TAlias extends string | undefined,
> = TAlias extends string ? TAlias : TDataset['name'];

export type AddPublishedDataset<
  TState extends AnyDatasetPublisherState,
  TDataset extends AnyDatasetInstance,
  TAlias extends string,
> = DatasetPublisherState<
  TState['registry'] & Record<TAlias, PublishedDataset<TDataset, TAlias>>
>;
