import { describe, expect, it } from 'vitest';
import { effectiveEntryTenant, semanticTenantConfigWarnings } from './tenant-column-warnings.js';

const orders = { name: 'orders', tenantKey: 'tenant_id' };
const countries = { name: 'countries', tenantKey: undefined };

describe('semanticTenantConfigWarnings', () => {
  it('skips entries without tenancy', () => {
    expect(semanticTenantConfigWarnings([
      { entry: 'orders', kind: 'dataset', dataset: orders },
      { entry: 'revenue', kind: 'metric', dataset: countries },
    ])).toEqual([]);
  });

  it('is silent when tenant.column matches the tenantKey, or is unset', () => {
    expect(semanticTenantConfigWarnings([
      { entry: 'a', kind: 'dataset', dataset: orders, tenant: { column: 'tenant_id' } },
      { entry: 'b', kind: 'dataset', dataset: orders, tenant: {} },
    ])).toEqual([]);
  });

  it('warns when tenant.column differs from a dataset tenantKey', () => {
    const [warning, ...rest] = semanticTenantConfigWarnings([
      { entry: 'orders', kind: 'dataset', dataset: orders, tenant: { column: 'org_id' } },
    ]);
    expect(rest).toEqual([]);
    expect(warning).toContain('tenant.column is "org_id"');
    expect(warning).toContain('tenantKey "tenant_id"');
  });

  it('warns when a tenant-scoped entry has no tenantKey', () => {
    const [warning] = semanticTenantConfigWarnings([
      { entry: 'revenue', kind: 'metric', dataset: countries, tenant: {} },
    ]);
    expect(warning).toContain('metric "revenue" (dataset "countries") has no tenantKey');
  });
});

describe('effectiveEntryTenant', () => {
  it('is undefined without global or entry tenancy', () => {
    expect(effectiveEntryTenant(undefined, undefined)).toBeUndefined();
  });

  it('uses entry-only settings', () => {
    expect(effectiveEntryTenant<{ column?: string }>(undefined, { column: 'org_id' })).toEqual({ column: 'org_id' });
  });

  it('lets an entry override the global column', () => {
    expect(effectiveEntryTenant({ column: 'org_id' }, { column: 'tenant_id' })).toEqual({ column: 'tenant_id' });
  });
});
