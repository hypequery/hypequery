import {
  validateProtocolDeploymentContract,
  validateProtocolDeploymentContractV3,
} from "@hypequery/protocol";

/**
 * One `orders` dataset in both deployment contract versions, for the surface
 * tests. The contract 3 one is Core's `window-and-shift-measures`
 * conformance shape (protocol-conformance `deployments-v3/success.json`)
 * widened with every contract 3 feature a surface describes: a segment, an
 * alternate time field, an approximate measure, rolling, cumulative, to-date
 * and shift measures, a measure filter and a sub-day default grain. Measure
 * filters stay plain comparisons: Core's `rehydrateProtocolDatasets` (which MCP
 * discovery runs) can't rebuild an `and`/`or` measure filter yet. Both are
 * event datasets (RFC 0027), which either version may declare.
 *
 * Each is the value Core's validator for its version returns, so a fixture
 * that drifts from the protocol fails at import.
 */
const dimensions = [
  {
    name: "tier",
    type: "string",
    source: { kind: "column", column: "tier" },
    filterable: true,
    groupable: true,
    label: "Customer tier",
  },
  {
    name: "status",
    type: "string",
    source: { kind: "column", column: "status" },
    filterable: true,
    groupable: true,
  },
  {
    name: "customerId",
    type: "string",
    source: { kind: "column", column: "customer_id" },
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

const allowedFilters = [
  { name: "status", field: "status", operators: ["eq", "in"] },
  { name: "createdAt", field: "createdAt", operators: ["gte", "lt", "between"] },
] as const;

const endpoint = {
  path: "/orders",
  access: { kind: "public" },
  tenant: { kind: "not-required" },
} as const;

const events = { entity: "customerId", event: "status" } as const;

export const CONTRACT_V2_FIXTURE = validateProtocolDeploymentContract({
  kind: "hypequery-deployment",
  version: 2,
  datasets: [
    {
      name: "orders",
      source: "orders",
      tenant: { kind: "not-required" },
      timeField: "createdAt",
      events,
      defaults: { timeGrain: "day" },
      dimensions,
      measures: [
        { name: "revenue", aggregation: "sum", field: "amount", filters: [] },
        {
          name: "customers",
          aggregation: "countDistinct",
          field: "customerId",
          filters: [],
        },
      ],
      filters: allowedFilters,
      relationships: [],
      endpoint,
    },
  ],
});

export const CONTRACT_V3_FIXTURE = validateProtocolDeploymentContractV3({
  kind: "hypequery-deployment",
  version: 3,
  datasets: [
    {
      name: "orders",
      source: "orders",
      tenant: { kind: "not-required" },
      timeField: "createdAt",
      alternateTimeFields: ["shippedAt"],
      events,
      defaults: { timeGrain: "hour" },
      dimensions,
      measures: [
        { name: "revenue", aggregation: "sum", field: "amount", filters: [] },
        {
          name: "paidRevenue",
          aggregation: "sum",
          field: "amount",
          filters: [
            {
              kind: "comparison",
              operator: "eq",
              left: { kind: "reference", name: "status" },
              right: { kind: "literal", value: "paid" },
            },
          ],
        },
        {
          name: "customers",
          aggregation: "approxCountDistinct",
          approximate: true,
          field: "customerId",
          filters: [],
        },
        {
          kind: "window",
          requiresTimeRange: true,
          name: "revenue7d",
          measure: "revenue",
          trailing: { amount: 7, unit: "day" },
        },
        {
          kind: "window",
          requiresTimeRange: true,
          name: "revenueRunningTotal",
          measure: "revenue",
          cumulative: true,
        },
        {
          kind: "window",
          requiresTimeRange: true,
          name: "revenueMtd",
          measure: "revenue",
          toDate: "month",
        },
        {
          kind: "shift",
          requiresTimeRange: true,
          name: "revenuePriorYear",
          measure: "revenue",
          interval: { amount: 1, unit: "year" },
        },
        {
          kind: "window",
          requiresTimeRange: true,
          name: "customers30d",
          measure: "customers",
          approximate: true,
          trailing: { amount: 30, unit: "day" },
        },
      ],
      allowedFilters,
      segments: [
        {
          name: "enterprise",
          label: "Enterprise",
          description: "Orders from enterprise-tier customers.",
          predicate: {
            kind: "comparison",
            operator: "eq",
            left: { kind: "reference", name: "tier" },
            right: { kind: "literal", value: "enterprise" },
          },
        },
      ],
      relationships: [],
      endpoint,
    },
  ],
});
