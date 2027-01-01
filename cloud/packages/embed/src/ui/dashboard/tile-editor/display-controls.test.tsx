// @vitest-environment jsdom
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ChartDisplay, ChartSpec } from "../lib/document";
import { withDisplayDefaults } from "../lib/chart-labels";
import { DisplayOptionsForm } from "./display-controls";

afterEach(cleanup);

/** The form over a dashboard's defaults; returns what the chart then draws with. */
function open(type: ChartSpec["type"], inherited?: ChartDisplay) {
  let own: ChartDisplay | undefined;
  function Host() {
    const [display, setDisplay] = useState<ChartDisplay | undefined>();
    own = display;
    return (
      <DisplayOptionsForm
        type={type}
        display={display}
        inherited={inherited}
        onDisplay={setDisplay}
      />
    );
  }
  render(<Host />);
  return {
    own: () => own,
    drawn: () => withDisplayDefaults({ type, display: own }, inherited).display,
  };
}
const pressed = (group: string) =>
  within(screen.getByRole("group", { name: group }))
    .getAllByRole("button")
    .filter((button) => button.getAttribute("aria-pressed") === "true")
    .map((button) => button.textContent);
const pick = (group: string, option: string) =>
  fireEvent.click(
    within(screen.getByRole("group", { name: group })).getByRole("button", { name: option }),
  );

describe("a tile's display options over its dashboard's", () => {
  it("shows what the dashboard sets, and lets the tile turn it back", () => {
    const chart = open("line", {
      dataLabels: true,
      gridStyle: "dashed",
      curve: "step",
      xAxis: { show: false },
    });
    const labels = screen.getByRole("checkbox", { name: "Show values on the chart" });
    expect((labels as HTMLInputElement).checked).toBe(true);
    expect(pressed("Grid style")).toEqual(["Dashed"]);
    fireEvent.click(labels);
    pick("Grid style", "Solid");
    pick("Line shape", "Smooth");
    fireEvent.click(screen.getAllByRole("checkbox", { name: "Show" })[0]!);
    expect(chart.drawn()).toEqual({
      dataLabels: false,
      gridStyle: "solid",
      curve: "smooth",
      xAxis: { show: true },
    });
    expect(pressed("Grid style")).toEqual(["Solid"]);
  });

  it("stores nothing for an option set back to what it would be anyway", () => {
    const chart = open("line");
    const labels = screen.getByRole("checkbox", { name: "Show values on the chart" });
    fireEvent.click(labels);
    expect(chart.own()).toEqual({ dataLabels: true });
    fireEvent.click(labels);
    pick("Line width", "Bold");
    pick("Line width", "Normal");
    expect(chart.own()).toBeUndefined();
  });

  it("keeps a hidden axis hidden when the tile only titles it", () => {
    const chart = open("bar", { xAxis: { show: false } });
    fireEvent.change(screen.getByRole("textbox", { name: "Category axis title" }), {
      target: { value: "Plan" },
    });
    expect(chart.drawn()?.xAxis).toEqual({ show: false, title: "Plan" });
  });

  it("turns a heatmap's values off, which it writes by itself", () => {
    const chart = open("heatmap");
    expect(pressed("Show values on the chart")).toEqual(["Auto"]);
    pick("Show values on the chart", "Off");
    expect(chart.own()).toEqual({ dataLabels: false });
    pick("Show values on the chart", "Auto");
    expect(chart.own()).toBeUndefined();
  });

  it("says why a stack has no log scale, and a 100% one no bounds", () => {
    const box = (name: string) => screen.getByRole("textbox", { name }) as HTMLInputElement;
    const log = () => screen.getByRole("checkbox", { name: "Log scale" }) as HTMLInputElement;
    const { rerender } = render(
      <DisplayOptionsForm type="bar" stack="stacked" display={{}} onDisplay={() => {}} />,
    );
    expect(log().disabled).toBe(true);
    expect(screen.getByRole("button", { name: "About the value axis" })).toBeTruthy();
    expect(box("Value axis maximum").disabled).toBe(false);
    rerender(<DisplayOptionsForm type="bar" stack="percent" display={{}} onDisplay={() => {}} />);
    expect(box("Value axis maximum").disabled).toBe(true);
    rerender(<DisplayOptionsForm type="bar" display={{}} onDisplay={() => {}} />);
    expect(log().disabled).toBe(false);
  });

  it("offers category options across categories and line options over time", () => {
    const { rerender } = render(
      <DisplayOptionsForm type="combo" display={{}} onDisplay={() => {}} />,
    );
    expect(screen.queryByRole("textbox", { name: "Categories shown" })).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Line shape" })).toBeNull();
    rerender(<DisplayOptionsForm type="combo" overTime display={{}} onDisplay={() => {}} />);
    expect(screen.queryByRole("textbox", { name: "Categories shown" })).toBeNull();
    expect(screen.queryByRole("group", { name: "Line shape" })).toBeTruthy();
  });
});
