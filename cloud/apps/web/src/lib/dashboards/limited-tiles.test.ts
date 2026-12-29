import { describe, expect, it } from "vitest";
import type { AnalysisDocument } from "@/lib/analyses/document";
import { ORDERS, PAYROLL, release, VISITS } from "@/lib/dataset-access/dataset-access.fixture";
import { narrowedFor } from "@/lib/dataset-access/member";
import { openDatasetVisibility } from "@/lib/dataset-access/narrow";
import {
  dashboardAsViewed,
  isClosedTile,
  openTilesOnly,
  type ViewerRelease,
} from "./limited-tiles";

const closed = new Set(["payroll"]);
const tile = (id: string, dataset: string, dimensions: string[] = []) => ({
  id,
  title: `Tile about ${dataset} ${dimensions}`,
  dataset,
  query: { dimensions, measures: ["total"] },
  chart: { type: "table" as const },
});
const DOCUMENT = {
  version: 1,
  title: "Company",
  tiles: [
    tile("visits", "visits"),
    tile("payroll", "payroll"),
    tile("joined", "orders", ["pay.region"]),
    tile("orders", "orders", ["region"]),
    tile("gone", "retired"),
    tile("typo", "visits", ["nope"]),
  ],
  filters: [],
} as unknown as AnalysisDocument;

function viewed(limited: boolean, mine = false) {
  const whole = { deployment: release(PAYROLL, ORDERS, VISITS) } as never as NonNullable<
    ViewerRelease["whole"]
  >;
  const access = limited
    ? { closed, visibility: openDatasetVisibility(whole.deployment, closed) }
    : { closed: new Set<string>() };
  const viewer: ViewerRelease = { whole, open: narrowedFor(whole, access), allCustomers: true };
  return { viewer, seen: dashboardAsViewed({ document: DOCUMENT, mine }, viewer) };
}

describe("a shared dashboard for someone its data is limited to others from", () => {
  it("says a tile has no access, and gives away nothing it was about", () => {
    const { seen } = viewed(true);
    const noAccess = seen.brokenTiles.filter((item) => item.noAccess).map((item) => item.tileId);
    // The dataset, a join into it, and one nobody publishes, which can't be told apart.
    expect(noAccess.sort()).toEqual(["gone", "joined", "payroll"]);
    expect(JSON.stringify(seen)).not.toMatch(/payroll "|pay\.|about payroll|retired/);
    expect(seen.document.tiles.find((item) => item.id === "payroll")).toMatchObject({
      title: "Limited data",
      dataset: "",
      query: {},
    });
    // Broken for everyone stays broken in the ordinary way.
    expect(seen.brokenTiles.find((item) => item.tileId === "typo")?.noAccess).toBeUndefined();
    expect(seen.document.tiles.find((item) => item.id === "orders")?.title).toContain("orders");
  });

  it("keeps the width a closed tile had, so the page doesn't move", () => {
    const { viewer } = viewed(true);
    const [first] = DOCUMENT.tiles;
    const tiles = [
      { ...first!, id: "bar", dataset: "payroll", chart: { type: "bar" } },
      { ...first!, id: "sized", dataset: "payroll", layout: { w: 1, height: 300 } },
    ];
    const seen = dashboardAsViewed(
      { document: { ...DOCUMENT, tiles } as unknown as AnalysisDocument, mine: false },
      viewer,
    );
    expect(seen.document.tiles.map((item) => item.layout)).toEqual([
      { w: 2 },
      { w: 1, height: 300 },
    ]);
  });

  it("changes nothing for someone who has access", () => {
    const { seen } = viewed(false);
    expect(seen.document).toBe(DOCUMENT);
    expect(seen.brokenTiles.some((item) => item.noAccess)).toBe(false);
  });

  it("reads a closed dataset in their own dashboard as one that isn't published", () => {
    const { seen, viewer } = viewed(true, true);
    expect(seen.document).toBe(DOCUMENT);
    const reason = (id: string) => seen.brokenTiles.find((item) => item.tileId === id)?.reason;
    expect(reason("payroll")).toBe(reason("gone"));
    expect(isClosedTile({ document: DOCUMENT, mine: true }, "payroll", viewer)).toBe(false);
  });

  it("leaves closed tiles out of a copy", () => {
    const { viewer } = viewed(true);
    expect(openTilesOnly(DOCUMENT, viewer).tiles.map((item) => item.id)).toEqual([
      "visits",
      "orders",
      "typo",
    ]);
    expect(isClosedTile({ document: DOCUMENT, mine: false }, "joined", viewer)).toBe(true);
    expect(isClosedTile({ document: DOCUMENT, mine: false }, "orders", viewer)).toBe(false);
  });
});
