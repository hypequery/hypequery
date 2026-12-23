import type { ProtocolDeploymentDataset } from "@hypequery/protocol";
import { describe, expect, it } from "vitest";

import { NODE_HEIGHT, NODE_WIDTH, layoutModel } from "./model-canvas";
import { withNodeOffsets } from "./model-canvas-offsets";

import { cameraForCanvasNode } from "./canvas-camera";

type Relationship = [name: string, kind: string, target: string, from: string, to: string];

function dataset(name: string, relationships: Relationship[] = [], timeField?: string) {
  return {
    name,
    source: `${name}_table`,
    tenant: { kind: "not-required" },
    ...(timeField ? { timeField } : {}),
    dimensions: [{ name: "id" }, { name: "label" }],
    measures: [{ name: "count" }],
    filters: [],
    relationships: relationships.map(([relName, kind, target, from, to]) => ({
      name: relName,
      kind,
      target,
      from,
      to,
      queryable: kind !== "hasMany",
    })),
  } as unknown as ProtocolDeploymentDataset;
}

const shop = () => [
  dataset("orders", [["customer", "belongsTo", "customers", "customerId", "id"]], "createdAt"),
  dataset("customers", [["orders", "hasMany", "orders", "id", "customerId"]]),
];

const xOf = (layout: ReturnType<typeof layoutModel>, name: string) =>
  layout.nodes.find((node) => node.name === name)!.x;

describe("layoutModel", () => {
  it("draws a relationship and its inverse as one many-to-one edge", () => {
    const { edges } = layoutModel(shop());
    expect(edges).toHaveLength(1);
    expect(edges[0]).toMatchObject({
      id: "orders.customerId->customers.id",
      from: "orders",
      to: "customers",
      cardinality: "Many to one",
      join: "orders.customerId = customers.id",
      relationships: ["customer", "orders"],
    });
  });

  it("normalises a lone hasMany so the many side is still on the left", () => {
    const layout = layoutModel([
      dataset("customers", [["orders", "hasMany", "orders", "id", "customerId"]]),
      dataset("orders"),
    ]);
    expect(layout.edges[0]).toMatchObject({ from: "orders", to: "customers" });
    expect(xOf(layout, "orders")).toBeLessThan(xOf(layout, "customers"));
  });

  it("lays a chain out left to right, many side first", () => {
    const layout = layoutModel([
      dataset("customers"),
      dataset("orders", [["customer", "belongsTo", "customers", "customerId", "id"]]),
      dataset("lineItems", [["order", "belongsTo", "orders", "orderId", "id"]]),
    ]);
    expect(xOf(layout, "lineItems")).toBeLessThan(xOf(layout, "orders"));
    expect(xOf(layout, "orders")).toBeLessThan(xOf(layout, "customers"));
  });

  it("marks hasOne as one to one", () => {
    const { edges } = layoutModel([
      dataset("orders", [["invoice", "hasOne", "invoices", "id", "orderId"]]),
      dataset("invoices"),
    ]);
    expect(edges[0]).toMatchObject({
      from: "invoices",
      to: "orders",
      cardinality: "One to one",
      join: "invoices.orderId = orders.id",
    });
  });

  it("draws a hasOne and its inverse belongsTo as one one-to-one edge", () => {
    const { edges } = layoutModel([
      dataset("orders", [["invoice", "hasOne", "invoices", "id", "orderId"]]),
      dataset("invoices", [["order", "belongsTo", "orders", "orderId", "id"]]),
    ]);
    expect(edges).toHaveLength(1);
    expect(edges[0]).toMatchObject({
      from: "invoices",
      to: "orders",
      cardinality: "One to one",
      relationships: ["invoice", "order"],
    });
  });

  it("loops a self-join off the dataset's right edge and widens the canvas for it", () => {
    const layout = layoutModel([
      dataset("employees", [["manager", "belongsTo", "employees", "managerId", "id"]]),
    ]);
    const [edge] = layout.edges;
    expect(edge).toMatchObject({ from: "employees", to: "employees" });
    expect(edge!.labelX).toBeGreaterThan(NODE_WIDTH);
    expect(layout.width).toBeGreaterThan(edge!.labelX);
  });

  it("survives a cycle and still places every dataset", () => {
    const layout = layoutModel([
      dataset("a", [["b", "belongsTo", "b", "bId", "id"]]),
      dataset("b", [["a", "belongsTo", "a", "aId", "id"]]),
    ]);
    expect(layout.nodes.map((node) => node.name).sort()).toEqual(["a", "b"]);
    expect(layout.edges).toHaveLength(2);
  });

  it("skips relationships to datasets that are not in the version", () => {
    const { edges } = layoutModel([
      dataset("orders", [["seller", "belongsTo", "sellers", "sellerId", "id"]]),
    ]);
    expect(edges).toEqual([]);
  });

  it("places datasets without relationships too", () => {
    const layout = layoutModel([...shop(), dataset("events")]);
    expect(layout.nodes.map((node) => node.name).sort()).toEqual(["customers", "events", "orders"]);
  });

  it("carries each dataset's source, counts and time field", () => {
    const orders = layoutModel(shop()).nodes.find((node) => node.name === "orders");
    expect(orders).toMatchObject({
      source: "orders_table",
      measures: 1,
      dimensions: 2,
      timeField: "createdAt",
    });
  });

  it("draws the same picture whatever order the datasets come in", () => {
    expect(layoutModel(shop().reverse())).toEqual(layoutModel(shop()));
  });

  it("keeps every node inside the canvas without overlaps", () => {
    const layout = layoutModel([
      dataset("customers"),
      dataset("sellers"),
      dataset("orders", [
        ["customer", "belongsTo", "customers", "customerId", "id"],
        ["seller", "belongsTo", "sellers", "sellerId", "id"],
      ]),
      dataset("refunds", [["customer", "belongsTo", "customers", "customerId", "id"]]),
      dataset("events"),
    ]);
    for (const node of layout.nodes) {
      expect(node.x + NODE_WIDTH).toBeLessThanOrEqual(layout.width);
      expect(node.y + node.height).toBeLessThanOrEqual(layout.height);
    }
    for (const a of layout.nodes) {
      for (const b of layout.nodes) {
        if (a === b) continue;
        const apart =
          a.x + NODE_WIDTH <= b.x ||
          b.x + NODE_WIDTH <= a.x ||
          a.y + a.height <= b.y ||
          b.y + b.height <= a.y;
        expect(apart).toBe(true);
      }
    }
  });

  it("returns an empty canvas for a version without datasets", () => {
    expect(layoutModel([])).toMatchObject({ nodes: [], edges: [] });
  });

  it("sizes cards to all their fields and connects joins at the matching rows", () => {
    const layout = layoutModel(shop());
    const orders = layout.nodes.find((node) => node.name === "orders")!;
    expect(orders.fields.map((field) => field.name)).toEqual([
      "id",
      "label",
      "customerId",
      "count",
    ]);
    expect(orders.height).toBeGreaterThan(NODE_HEIGHT);
    expect(layout.edges[0]!.path).toContain(
      `M ${orders.x + NODE_WIDTH} ${orders.y + 76 + 2 * 24 - 4}`,
    );
  });
});

describe("canvas dataset focus", () => {
  it("centers an off-screen dataset at readable zoom", () => {
    const node = layoutModel([dataset("orders")]).nodes[0]!;
    const positioned = { ...node, x: 1600, y: 900 };
    const camera = cameraForCanvasNode(positioned, { width: 1000, height: 600 });
    expect(camera.zoom).toBe(1);
    expect(camera.x + (positioned.x + NODE_WIDTH / 2) * camera.zoom).toBe(500);
    expect(camera.y + (positioned.y + positioned.height / 2) * camera.zoom).toBe(300);
  });
  it("fits tall cards without zooming beyond native size", () => {
    const node = { ...layoutModel([dataset("orders")]).nodes[0]!, height: 1000 };
    const camera = cameraForCanvasNode(node, { width: 1000, height: 600 });
    expect(camera.zoom).toBeCloseTo(0.48);
    expect(node.height * camera.zoom).toBe(480);
  });
});

describe("dragged tables", () => {
  it("moves a dragged table and re-routes its joins, leaving the rest where they were", () => {
    const layout = layoutModel(shop());
    const [moved, still] = layout.nodes;
    const dragged = withNodeOffsets(layout, { [moved!.name]: { x: 40, y: 120 } });
    const after = dragged.nodes.find((node) => node.name === moved!.name)!;
    expect([after.x, after.y]).toEqual([moved!.x + 40, moved!.y + 120]);
    expect(dragged.nodes.find((node) => node.name === still!.name)).toEqual(still);
    const touching = layout.edges.filter(
      (edge) => edge.from === moved!.name || edge.to === moved!.name,
    );
    for (const edge of touching)
      expect(dragged.edges.find((item) => item.id === edge.id)!.path).not.toBe(edge.path);
    expect(withNodeOffsets(layout, {})).toBe(layout);
  });
});
