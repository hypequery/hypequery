import { describe, expect, it } from 'vitest';
import { projectAgentSafeCatalog } from '../agent-catalog.js';
import { dataset } from '../dataset.js';
import { dimension } from '../field.js';
import { measure } from '../measure.js';
import { getDatasetCatalog } from '../catalog.js';
import { buildCanonicalSemanticQuerySchemas } from '../semantic-query-schema.js';
import { belongsTo } from '../relationships.js';
import { publishDatasets } from './publisher.js';

const Orders = dataset('orders', {
  source: 'orders',
  timeKey: 'created_at',
  dimensions: {
    status: dimension.string(),
    createdAt: dimension.timestamp({ column: 'created_at' }),
  },
  measures: {
    revenue: measure.sum('amount'),
  },
});

const Customers = dataset('customers', {
  source: 'customers',
  dimensions: { id: dimension.string() },
  measures: { count: measure.count('id') },
});


describe('dataset publisher', () => {
  it('publishes datasets without mutating their definitions', () => {
    const registry = publishDatasets()
      .publish(Orders)
      .publish(Customers, { alias: 'accounts' })
      .build();

    expect(Object.keys(registry)).toEqual(['accounts', 'orders']);
    expect(registry.accounts.name).toBe('accounts');
    expect(getDatasetCatalog(registry.accounts).name).toBe('accounts');
    expect(registry.orders).not.toBe(Orders);
  });

  it('preserves the existing semantic query behavior for matching public names', () => {
    const legacy = { orders: Orders };
    const published = publishDatasets()
      .publish(Orders)
      .build();

    const legacySchemas = buildCanonicalSemanticQuerySchemas(legacy);
    const publishedSchemas = buildCanonicalSemanticQuerySchemas(published);

    expect(publishedSchemas.queryDatasetJsonSchema).toEqual(legacySchemas.queryDatasetJsonSchema);
    expect(publishedSchemas.manifestHash).toBe(legacySchemas.manifestHash);
  });

  it('points relationships at the alias their target was published under', () => {
    const Accounts = dataset('account_records', {
      source: 'accounts',
      dimensions: { id: dimension.string(), country: dimension.string() },
    });
    const Invoices = dataset('invoices', {
      source: 'invoices',
      dimensions: { id: dimension.string(), accountId: dimension.string() },
      relationships: {
        account: belongsTo(() => Accounts, { from: 'accountId', to: 'id' }),
      },
    });

    const registry = publishDatasets()
      .publish(Accounts, { alias: 'accounts' })
      .publish(Invoices)
      .build();

    // Without rewiring, `target()` still returns the original instance, so the
    // catalog would advertise `account_records` — a dataset the agent cannot
    // find in this registry.
    expect(getDatasetCatalog(registry.invoices).relationships.account)
      .toMatchObject({ target: 'accounts' });
    expect(projectAgentSafeCatalog(registry).datasets)
      .toContainEqual(expect.objectContaining({
        name: 'invoices',
        relationships: [{
          name: 'account',
          target: 'accounts',
          fields: ['account.country', 'account.id'],
        }],
      }));
    // Every advertised target resolves inside the published registry.
    for (const published of Object.values(registry)) {
      for (const relationship of Object.values(published.relationships)) {
        expect(Object.keys(registry)).toContain(relationship.target().name);
      }
    }
  });

  it('leaves a relationship alone when its target is not published', () => {
    const Warehouses = dataset('warehouses', {
      source: 'warehouses',
      dimensions: { id: dimension.string() },
    });
    const Shipments = dataset('shipments', {
      source: 'shipments',
      dimensions: { id: dimension.string(), warehouseId: dimension.string() },
      relationships: {
        warehouse: belongsTo(() => Warehouses, { from: 'warehouseId', to: 'id' }),
      },
    });

    const registry = publishDatasets().publish(Shipments).build();

    expect(getDatasetCatalog(registry.shipments).relationships.warehouse)
      .toMatchObject({ target: 'warehouses' });
  });

  it('rewires relationships between two aliased datasets', () => {
    const Left = dataset('left_source', {
      source: 'left',
      dimensions: { id: dimension.string() },
    });
    const Right = dataset('right_source', {
      source: 'right',
      dimensions: { id: dimension.string(), leftId: dimension.string() },
      relationships: { left: belongsTo(() => Left, { from: 'leftId', to: 'id' }) },
    });

    const registry = publishDatasets()
      .publish(Left, { alias: 'zebra' })
      .publish(Right, { alias: 'alpha' })
      .build();

    // `alpha` sorts before `zebra`, so its target is materialized after it —
    // the lookup must resolve on call rather than at rewiring time.
    expect(getDatasetCatalog(registry.alpha).relationships.left)
      .toMatchObject({ target: 'zebra' });
  });

  it('rejects invalid names, aliases, and duplicate datasets', () => {
    expect(() => publishDatasets().publish(Orders, { alias: 'sales-orders' })).toThrow(
      'Published dataset name "sales-orders"',
    );
    expect(() => publishDatasets()
      .publish(Orders, { alias: 'analytics' })
      .publish(Customers, { alias: 'analytics' }))
      .toThrow('Dataset alias "analytics" is already published.');
    expect(() => publishDatasets()
      .publish(Orders)
      .publish(Orders, { alias: 'archived_orders' }))
      .toThrow('Dataset "orders" is already published.');
  });
});
