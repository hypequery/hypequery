import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PropsWithChildren } from 'react';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createAnalyticsHooks } from './analyticsHooks.js';

type SemanticApi = {
  'dataset:orders': {
    input: { dimensions?: string[]; measures?: string[]; filters?: Array<{ field: string; operator: string; value: unknown }> };
    output: { data: Array<{ country: string; revenue: number }> };
  };
};

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
    },
  });
  return ({ children }: PropsWithChildren) => (
    <QueryClientProvider client={queryClient}>
      {children}
    </QueryClientProvider>
  );
}

function mockSuccessResponse<T>(data: T) {
  return {
    ok: true,
    status: 200,
    json: () => Promise.resolve(data),
  } as Response;
}

describe('createAnalyticsHooks', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
  });

  it('queries datasets through useDataset without exposing dataset: keys', async () => {
    fetchMock.mockResolvedValue(mockSuccessResponse({ data: [{ country: 'US', revenue: 120 }] }));

    const { useDataset } = createAnalyticsHooks<SemanticApi>({
      baseUrl: '/api/analytics',
      fetchFn: fetchMock as unknown as typeof fetch,
      config: {
        'dataset:orders': { method: 'POST', path: '/api/analytics/datasets/orders/query' },
      },
    });

    const { result } = renderHook(
      () => useDataset('orders', { dimensions: ['country'], measures: ['revenue'] }),
      { wrapper: createWrapper() },
    );

    await waitFor(() => {
      expect(result.current.data).toEqual({ data: [{ country: 'US', revenue: 120 }] });
    });

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/analytics/datasets/orders/query',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ dimensions: ['country'], measures: ['revenue'] }),
      }),
    );
  });

  it('resolves semantic config paths against an absolute baseUrl host', async () => {
    fetchMock.mockResolvedValue(mockSuccessResponse({ data: [{ country: 'US', revenue: 42 }] }));

    const { useDataset } = createAnalyticsHooks<SemanticApi>({
      baseUrl: 'https://api.example.com/hypequery',
      fetchFn: fetchMock as unknown as typeof fetch,
      config: {
        'dataset:orders': { method: 'POST', path: '/api/analytics/datasets/orders/query' },
      },
    });

    const { result } = renderHook(
      () => useDataset('orders', { measures: ['revenue'] }),
      { wrapper: createWrapper() },
    );

    await waitFor(() => {
      expect(result.current.data).toEqual({ data: [{ country: 'US', revenue: 42 }] });
    });

    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.example.com/api/analytics/datasets/orders/query',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ measures: ['revenue'] }),
      }),
    );
  });
});
