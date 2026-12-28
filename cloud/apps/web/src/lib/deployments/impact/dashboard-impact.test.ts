import { describe, expect, it } from "vitest";
import type { AnalysisDocument } from "@/lib/analyses/document";
import { dashboardsBrokenBy } from "./dashboard-impact";

const dataset = (measures: string[]) => ({
  name: "orders",
  endpoint: { path: "/orders" },
  dimensions: [{ name: "region", filterable: true }],
  measures: measures.map((name) => ({ name })),
  filters: [],
  relationships: [],
});
const before = { datasets: [dataset(["revenue", "orders"])] } as never;
const after = { datasets: [dataset(["orders"])] } as never;

const tile = (id: string, measure: string) =>
  ({
    id,
    title: `Tile ${id}`,
    dataset: "orders",
    query: { dimensions: ["region"], measures: [measure] },
    chart: { type: "bar", x: "region", y: [measure] },
  }) as AnalysisDocument["tiles"][number];
const doc = (...tiles: AnalysisDocument["tiles"]): AnalysisDocument => ({
  version: 1,
  title: "x",
  tiles,
  filters: [],
});

describe("dashboards a publish breaks", () => {
  it("names dashboards the viewer can open, and only counts the rest", () => {
    const breakage = dashboardsBrokenBy(
      [
        {
          id: "a",
          title: "Mine",
          document: doc(tile("1", "revenue"), tile("2", "orders")),
          visible: true,
          createdById: "me",
        },
        {
          id: "b",
          title: "Team",
          document: doc(tile("3", "revenue")),
          visible: true,
          createdById: "them",
        },
        {
          id: "c",
          title: "Secret",
          document: doc(tile("4", "revenue")),
          visible: false,
          createdById: "them",
        },
        {
          id: "d",
          title: "Fine",
          document: doc(tile("5", "orders")),
          visible: true,
          createdById: "them",
        },
      ],
      before,
      after,
      "me",
    );
    expect(breakage.tileCount).toBe(3);
    expect(breakage.privateCount).toBe(1);
    expect(breakage.dashboards).toEqual([
      {
        id: "a",
        title: "Mine",
        mine: true,
        tiles: [{ tileId: "1", title: "Tile 1", missing: ["revenue"] }],
      },
      {
        id: "b",
        title: "Team",
        mine: false,
        tiles: [{ tileId: "3", title: "Tile 3", missing: ["revenue"] }],
      },
    ]);
    expect(JSON.stringify(breakage)).not.toContain("Secret");
  });

  it("leaves out tiles that were already broken before this publish", () => {
    const breakage = dashboardsBrokenBy(
      [
        {
          id: "a",
          title: "Old",
          document: doc(tile("1", "gone")),
          visible: true,
          createdById: "x",
        },
      ],
      before,
      after,
      "me",
    );
    expect(breakage).toEqual({ dashboards: [], privateCount: 0, tileCount: 0 });
  });
});
