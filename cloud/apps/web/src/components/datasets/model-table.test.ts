import {
  prepareProtocolDeploymentContract,
  type ProtocolDeploymentDataset,
} from "@hypequery/protocol";
import { describe, expect, it } from "vitest";

import { dimensionRows, filterRows, measureRows, relationshipRows } from "./model-table";
import { orders, ordersContract } from "./model-table.fixtures";

describe("fixtures", () => {
  it("are a contract the protocol accepts", () => {
    expect(() => prepareProtocolDeploymentContract(ordersContract)).not.toThrow();
  });
});

describe("measureRows", () => {
  it("says what a merge counts, the SQL it runs and why it stays right", () => {
    const states = {
      ...orders,
      measures: [
        { name: "users", aggregation: "merge", stateFunction: "uniq", field: "users", filters: [] },
      ],
    } as unknown as ProtocolDeploymentDataset;
    expect(measureRows(states)[0]).toMatchObject({
      type: "Unique count (merged)",
      definition: "uniqMerge(users)",
      note: "Combines stored states, so a longer period counts each value once.",
    });
  });
  it("names each aggregation and shows what it computes", () => {
    expect(
      measureRows(orders).map(({ name, type, definition }) => [name, type, definition]),
    ).toEqual([
      ["revenue", "Sum", "amount"],
      ["paidOrders", "Count distinct", "id"],
      ["p95", "Percentile (p95)", "amount"],
      ["netRevenue", "Sum", "SQL: amount - refunded_amount"],
      ["lastStatus", "Arg max", "status by createdAt"],
      ["averageOrder", "Derived", "revenue / nullIfZero(paidOrders)"],
    ]);
  });

  it("names nested and total measures and the measure they read", () => {
    const multiStage = {
      ...orders,
      measures: [
        { kind: "nested", name: "peak", measure: "revenue", grain: ["status"], then: "max" },
        { kind: "total", name: "allRevenue", measure: "revenue", keep: [] },
      ],
    } as unknown as ProtocolDeploymentDataset;
    expect(
      measureRows(multiStage).map(({ name, type, definition }) => [name, type, definition]),
    ).toEqual([
      ["peak", "Nested", "of revenue"],
      ["allRevenue", "Total", "of revenue"],
    ]);
  });

  it("shows fixed filters, format, label and description", () => {
    const [revenue, paidOrders] = measureRows(orders);
    expect(revenue).toMatchObject({
      label: "Revenue",
      format: "currency (USD)",
      description: "Total paid order value.",
      filters: [],
    });
    expect(paidOrders).toMatchObject({
      label: "paidOrders",
      filters: ["status = 'paid'"],
      format: null,
    });
  });
});

describe("dimensionRows and filterRows", () => {
  it("shows each dimension's column, the time field and its flags", () => {
    expect(dimensionRows(orders)).toEqual([
      {
        name: "status",
        label: "Status",
        type: "string",
        column: "status",
        isTimeField: false,
        isAlternateTimeField: false,
        filterable: true,
        filterName: "status",
        groupable: true,
        description: "Where the order is.",
      },
      {
        name: "createdAt",
        label: "createdAt",
        type: "timestamp",
        column: "created_at",
        isTimeField: true,
        isAlternateTimeField: false,
        filterable: true,
        // Filterable without a declared filter: Datasets takes the union (RFC 0024).
        filterName: "createdAt",
        groupable: false,
        description: null,
      },
      expect.objectContaining({ name: "region", column: "SQL: lower(region)" }),
    ]);
  });

  it("lists filter operators as symbols", () => {
    expect(filterRows(orders)).toEqual([
      {
        name: "status",
        label: "Status",
        field: "status",
        operators: "=, in, ≠",
        description: null,
        generated: false,
      },
    ]);
  });
});

describe("relationshipRows", () => {
  it("shows cardinality and the join for every relationship kind", () => {
    expect(relationshipRows(orders)).toEqual([
      {
        name: "customer",
        cardinality: "Many to one",
        target: "customers",
        join: "orders.customerId = customers.id",
        queryable: true,
      },
      {
        name: "items",
        cardinality: "One to many",
        target: "lineItems",
        join: "orders.id = lineItems.orderId",
        queryable: false,
      },
      {
        name: "invoice",
        cardinality: "One to one",
        target: "invoices",
        join: "orders.id = invoices.orderId",
        queryable: true,
      },
    ]);
  });
});
