import type {
  UseQueryOptions as TanstackUseQueryOptions,
  UseQueryResult,
  UseInfiniteQueryOptions as TanstackUseInfiniteQueryOptions,
  UseInfiniteQueryResult,
  InfiniteData,
} from '@tanstack/react-query';
import { createHooks, type CreateHooksConfig } from './createHooks.js';
import { HttpError } from './errors.js';
import type { ExtractNames, QueryInput, QueryOutput, QueryOutputForInput } from './types.js';
import type { WithPageMeta } from './utils/response-meta.js';

type DatasetKey<Name extends string> = `dataset:${Name}`;
type DatasetNamesFromApi<Api> =
  ExtractNames<Api> extends infer Key
    ? Key extends `dataset:${infer Name}`
      ? Name
      : never
    : never;

type QueryKey<Name extends string, Input> = Input extends never
  ? ['hypequery', string, Name]
  : ['hypequery', string, Name, Input];

type QueryOptions<Api, Key extends ExtractNames<Api>> = Omit<
  TanstackUseQueryOptions<
    QueryOutput<Api, Key>,
    HttpError,
    QueryOutput<Api, Key>,
    QueryKey<Key, QueryInput<Api, Key>>
  >,
  'queryKey' | 'queryFn'
>;

/** Query options whose `select` receives the projected response; `TData` is what `select` returns. */
type ProjectedQueryOptions<Api, Key extends ExtractNames<Api>, TProjected, TData> = Omit<
  TanstackUseQueryOptions<TProjected, HttpError, TData, QueryKey<Key, QueryInput<Api, Key>>>,
  'queryKey' | 'queryFn'
>;

/** Infinite-query options parameterized by the projected page type. */
type InfiniteQueryOptions<Api, Key extends ExtractNames<Api>, TPage> = Omit<
  TanstackUseInfiniteQueryOptions<
    TPage,
    HttpError,
    InfiniteData<TPage, number>,
    QueryKey<Key, QueryInput<Api, Key>>,
    number
  >,
  'queryKey' | 'queryFn' | 'getNextPageParam' | 'initialPageParam'
>;

export type CreateAnalyticsHooksConfig<
  Api extends Record<string, { input: any; output: any }>,
> = CreateHooksConfig<Api>;

export function createAnalyticsHooks<
  Api extends Record<string, { input: any; output: any }>,
>(config?: CreateAnalyticsHooksConfig<Api>) {
  const hooks = createHooks<Api>(config);

  function useDataset<Name extends DatasetNamesFromApi<Api>>(
    ...args: QueryInput<Api, Extract<ExtractNames<Api>, DatasetKey<Name>>> extends never
      ? [name: Name, options?: QueryOptions<Api, Extract<ExtractNames<Api>, DatasetKey<Name>>>]
      : never
  ): UseQueryResult<QueryOutput<Api, Extract<ExtractNames<Api>, DatasetKey<Name>>>, HttpError>;
  function useDataset<
    Name extends DatasetNamesFromApi<Api>,
    const TInput extends QueryInput<Api, Extract<ExtractNames<Api>, DatasetKey<Name>>>,
    TData = QueryOutputForInput<Api, Extract<ExtractNames<Api>, DatasetKey<Name>>, TInput>,
  >(
    name: Name,
    input: TInput,
    options?: ProjectedQueryOptions<
      Api,
      Extract<ExtractNames<Api>, DatasetKey<Name>>,
      QueryOutputForInput<Api, Extract<ExtractNames<Api>, DatasetKey<Name>>, TInput>,
      TData
    >,
  ): UseQueryResult<TData, HttpError>;
  function useDataset(
    ...args: any[]
  ): UseQueryResult<any, HttpError> {
    const [name, ...rest] = args as [string, ...unknown[]];
    const key = `dataset:${String(name)}` as Extract<ExtractNames<Api>, DatasetKey<string>>;
    return (hooks.useQuery as any)(key, ...rest);
  }

  function useInfiniteDataset<
    Name extends DatasetNamesFromApi<Api>,
    const TInput extends QueryInput<Api, Extract<ExtractNames<Api>, DatasetKey<Name>>>,
  >(
    name: Name,
    input: TInput,
    options?: InfiniteQueryOptions<
      Api,
      Extract<ExtractNames<Api>, DatasetKey<Name>>,
      WithPageMeta<QueryOutputForInput<Api, Extract<ExtractNames<Api>, DatasetKey<Name>>, TInput>>
    >,
  ): UseInfiniteQueryResult<
    InfiniteData<
      WithPageMeta<QueryOutputForInput<Api, Extract<ExtractNames<Api>, DatasetKey<Name>>, TInput>>,
      number
    >,
    HttpError
  > {
    const key = `dataset:${String(name)}` as Extract<ExtractNames<Api>, DatasetKey<Name>>;
    return (hooks.useInfiniteQuery as any)(key, input, options);
  }

  return {
    ...hooks,
    useDataset,
    useInfiniteDataset,
  } as const;
}
