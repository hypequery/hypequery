import { describe, expect, it } from "vitest";
import { safeBack, tileEditorHref } from "./routes";

describe("the tile editor's page address", () => {
  it("names the tile, or new, with the tab, the dashboard's view and the way back", () => {
    expect(tileEditorHref("d1", "t1")).toBe("/dashboards/d1/tiles/t1");
    expect(tileEditorHref("d1", null)).toBe("/dashboards/d1/tiles/new");
    expect(
      tileEditorHref("d1", "t1", {
        tab: "filters",
        view: "f.region=EMEA&d=all",
        back: "/chat?x=1",
      }),
    ).toBe(
      "/dashboards/d1/tiles/t1?tab=filters&view=f.region%3DEMEA%26d%3Dall&back=%2Fchat%3Fx%3D1",
    );
    // Data is the editor's first tab, so it isn't written.
    expect(tileEditorHref("d1", "t1", { tab: "data" })).toBe("/dashboards/d1/tiles/t1");
  });

  it("goes back only to a path on this app", () => {
    expect(safeBack("/dashboards/d1?f.region=EMEA", "/dashboards/d1")).toBe(
      "/dashboards/d1?f.region=EMEA",
    );
    for (const outside of ["https://evil.test", "//evil.test", "/\\evil.test", "evil", "", null])
      expect(safeBack(outside, "/dashboards/d1")).toBe("/dashboards/d1");
  });
});
