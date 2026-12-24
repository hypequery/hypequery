// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ModelNavigationMenu, modelPageLabel } from "./model-menu";

afterEach(cleanup);

const datasets = [{ name: "orders", source: { kind: "table", table: "orders" } }] as never;

describe("the Data model's menu beside the chat", () => {
  it("names the open page", () => {
    expect(modelPageLabel(null)).toBe("Data model");
    expect(modelPageLabel({ view: "diagram" })).toBe("Diagram");
    expect(modelPageLabel({ view: "documents", doc: "glossary" })).toBe("Documents · Glossary");
    expect(modelPageLabel({ view: "dataset", dataset: "orders", tab: "measures" })).toBe(
      "orders · Measures",
    );
  });

  it("opens the pages in a popover and closes it once one is picked", () => {
    const onNavigate = vi.fn();
    render(
      <ModelNavigationMenu
        datasets={datasets}
        page={{ view: "diagram" }}
        views={[{ view: "diagram" }, { view: "documents" }]}
        onNavigate={onNavigate}
      />,
    );
    const trigger = screen.getByRole("button", { name: "Data model pages" });
    expect(trigger.textContent).toContain("Diagram");
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("button", { name: /Documents/ }));
    fireEvent.click(screen.getByRole("button", { name: "Glossary" }));
    expect(onNavigate).toHaveBeenCalledWith({ view: "documents", doc: "glossary" });
    expect(screen.queryByRole("button", { name: "Glossary" })).toBeNull();
  });
});
