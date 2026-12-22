/**
 * One dataset in both contract versions. The contract 3 one is Core's
 * `window-and-shift-measures` conformance fixture (protocol-conformance
 * `deployments-v3/success.json`) with a segment and an alternate time field,
 * and the contract 2 one is the same dataset without the contract 3 features.
 */
const dimensions = [
  {
    name: "tier",
    type: "string",
    source: { kind: "column", column: "tier" },
    filterable: true,
    groupable: true,
  },
  {
    name: "status",
    type: "string",
    source: { kind: "column", column: "status" },
    filterable: true,
    groupable: true,
  },
  {
    name: "amount",
    type: "number",
    source: { kind: "column", column: "amount" },
    filterable: true,
    groupable: true,
  },
  {
    name: "createdAt",
    type: "timestamp",
    source: { kind: "column", column: "created_at" },
    filterable: true,
    groupable: true,
  },
  {
    name: "shippedAt",
    type: "timestamp",
    source: { kind: "column", column: "shipped_at" },
    filterable: true,
    groupable: true,
  },
] as const;

const allowedFilters = [{ name: "status", field: "status", operators: ["eq", "in"] }] as const;

export const CONTRACT_V2_FIXTURE = {
  kind: "hypequery-deployment",
  version: 2,
  datasets: [
    {
      name: "orders",
      source: "orders",
      tenant: { kind: "not-required" },
      timeField: "createdAt",
      dimensions,
      measures: [{ name: "revenue", aggregation: "sum", field: "amount", filters: [] }],
      filters: allowedFilters,
      relationships: [],
      endpoint: {
        path: "/orders",
        access: { kind: "public" },
        tenant: { kind: "not-required" },
      },
    },
  ],
} as const;

export const CONTRACT_V3_FIXTURE = {
  kind: "hypequery-deployment",
  version: 3,
  datasets: [
    {
      name: "orders",
      source: "orders",
      tenant: { kind: "not-required" },
      timeField: "createdAt",
      alternateTimeFields: ["shippedAt"],
      dimensions,
      measures: [
        { name: "revenue", aggregation: "sum", field: "amount", filters: [] },
        {
          kind: "window",
          requiresTimeRange: true,
          name: "revenue7d",
          measure: "revenue",
          trailing: { amount: 7, unit: "day" },
        },
        {
          kind: "shift",
          requiresTimeRange: true,
          name: "revenuePriorYear",
          measure: "revenue",
          interval: { amount: 1, unit: "year" },
        },
      ],
      allowedFilters,
      segments: [
        {
          name: "enterprise",
          predicate: {
            kind: "comparison",
            operator: "eq",
            left: { kind: "reference", name: "tier" },
            right: { kind: "literal", value: "enterprise" },
          },
        },
      ],
      relationships: [],
      endpoint: {
        path: "/orders",
        access: { kind: "public" },
        tenant: { kind: "not-required" },
      },
    },
  ],
} as const;
