// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ExportMenu } from "./export-menu";

afterEach(cleanup);

it("stays closed after a rerun disables it, rather than reopening by itself", () => {
  const menu = (disabled: boolean) => (
    <ExportMenu title="Revenue" rows={[{ revenue: 1 }]} labels={{}} disabled={disabled} />
  );
  const { rerender } = render(menu(false));
  fireEvent.click(screen.getByRole("button", { name: "Download" }));
  expect(screen.getByRole("menu", { name: "Download Revenue" })).toBeTruthy();
  rerender(menu(true));
  expect(screen.queryByRole("menu")).toBeNull();
  rerender(menu(false));
  expect(screen.queryByRole("menu")).toBeNull();
});
