// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  DashboardSourceProvider,
  TilePreview,
  type DashboardSource,
  type TileSql,
} from "@hypequery/embed/internal/dashboard";
import type { AnalysisTile } from "@/lib/analyses/document";
import { cloudDashboardSource } from "../cloud-source";

afterEach(cleanup);

const tile = {
  id: "preview",
  title: "Revenue by status",
  dataset: "orders",
  query: { measures: ["revenue"], dimensions: ["status"] },
  chart: { type: "bar", x: "status", y: ["revenue"] },
} as unknown as AnalysisTile;

const compiled: TileSql = {
  statements: [
    {
      sql: "SELECT\n  status,\n  SUM(amount) AS `revenue`\nFROM\n  shop.orders\nWHERE\n  status = ?",
      parameters: ["paid", 3, null],
      preflight: [],
    },
  ],
};

function preview(sql: boolean) {
  const cloud = cloudDashboardSource(true, { sql });
  const compileTile = vi.fn(async () => compiled);
  const source: DashboardSource = {
    ...cloud,
    runTile: vi.fn(async () => ({ rows: [{ status: "paid", revenue: 10 }], notes: [] }) as never),
    ...(sql ? { compileTile } : {}),
  };
  render(
    <DashboardSourceProvider source={source}>
      <TilePreview tile={tile} blocked={null} />
    </DashboardSourceProvider>,
  );
  return { compileTile };
}

describe("the tile preview's SQL", () => {
  it("shows the SQL the tile runs, with its parameters, once asked", async () => {
    const { compileTile } = preview(true);
    expect(compileTile).not.toHaveBeenCalled();
    await userEvent.setup({ delay: null }).click(screen.getByRole("button", { name: "SQL" }));
    await waitFor(() => expect(screen.getByText(/shop\.orders/)).toBeTruthy());
    expect(compileTile).toHaveBeenCalledWith(
      expect.objectContaining({ dataset: "orders" }),
      { kind: "preview" },
      expect.any(AbortSignal),
    );
    expect(screen.getAllByRole("definition")).toHaveLength(3);
    expect(screen.getByText("'paid'")).toBeTruthy();
    expect(screen.getByText("NULL")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy code" })).toBeTruthy();
  });

  it("offers no SQL to a viewer who may not see it", () => {
    preview(false);
    expect(screen.queryByRole("button", { name: "SQL" })).toBeNull();
  });
});
