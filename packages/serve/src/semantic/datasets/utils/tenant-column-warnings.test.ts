import { describe, expect, it } from 'vitest';
import { semanticTenantConfigWarnings } from './tenant-column-warnings.js';

const scoped = { entry: 'orders', kind: 'dataset' as const, dataset: { name: 'orders', tenantKey: 'tenant_id' } };
const shared = { entry: 'revenue', kind: 'metric' as const, dataset: { name: 'countries', tenantKey: undefined } };

describe('semanticTenantConfigWarnings', () => {
  it('is silent when tenancy is not configured', () => {
    expect(semanticTenantConfigWarnings(undefined, [scoped, shared])).toEqual([]);
  });

  it('is silent when tenant.column matches the tenantKey, or is unset', () => {
    expect(semanticTenantConfigWarnings({ column: 'tenant_id' }, [scoped])).toEqual([]);
    expect(semanticTenantConfigWarnings({}, [scoped])).toEqual([]);
  });

  it('warns when tenant.column differs from a dataset tenantKey', () => {
    const [warning, ...rest] = semanticTenantConfigWarnings({ column: 'org_id' }, [scoped]);
    expect(rest).toEqual([]);
    expect(warning).toContain('tenant.column is "org_id"');
    expect(warning).toContain('tenantKey "tenant_id"');
  });

  it('warns when a served dataset has no tenantKey', () => {
    const [warning] = semanticTenantConfigWarnings({}, [shared]);
    expect(warning).toContain('metric "revenue" (dataset "countries") has no tenantKey');
  });
});
