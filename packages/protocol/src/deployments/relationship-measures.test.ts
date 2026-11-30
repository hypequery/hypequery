import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { datasetRelationshipMeasures, relationshipMeasureRefusal } from './relationship-measures.js';
import { validateProtocolDeploymentContract } from './validate.js';

const { contract } = JSON.parse(readFileSync(
  new URL('../../../../specs/security-protocol/drafts/relationship-measures-v1/cases.json', import.meta.url), 'utf8',
)) as { contract: unknown };
const datasets = new Map(validateProtocolDeploymentContract(contract).datasets.map(dataset => [String(dataset.name), dataset]));
const orders = datasets.get('orders')!;

describe('RFC 0015 relationship measures from a contract', () => {
  it('lists every selectable one-hop measure, relationship by relationship', () => {
    expect(datasetRelationshipMeasures(orders, datasets).map(entry => entry.name)).toEqual([
      'customer.maxCredit', 'customer.segments', 'customer.vipCount',
      'profile.avgPoints', 'profile.totalPoints',
    ]);
  });

  it.each([
    ['customer', 'totalCredit', /cannot use sum through belongsTo/],
    ['customer', 'customerCount', /cannot use count through belongsTo/],
    ['customer', 'creditPerCustomer', /must reference a base aggregate/],
    ['customer', 'loudSegments', /SQL-backed measure/],
    ['customer', 'euCustomers', /second hop/],
    ['lines', 'skus', /cannot traverse hasMany/],
  ] as const)('refuses %s.%s by the rule', (relationshipName, measureName, reason) => {
    const relationship = orders.relationships.find(entry => String(entry.name) === relationshipName)!;
    const target = datasets.get(String(relationship.target))!;
    const measure = (target.measures as readonly { name: unknown }[]).find(entry => String(entry.name) === measureName)!;
    expect(relationshipMeasureRefusal(relationship, target, measure)).toMatch(reason);
  });
});
