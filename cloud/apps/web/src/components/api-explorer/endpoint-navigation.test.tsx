// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EndpointNavigation } from "./endpoint-navigation";

afterEach(cleanup);
const endpoint = (key: string, name: string) =>
  ({ key, name, path: `/${key}`, method: "POST", summary: "", tags: [] }) as never;
const endpoints = [endpoint("orders", "Orders"), endpoint("invoices", "Invoices")];

describe("the APIs sidebar", () => {
  it("lists every API, searches them, and selects one", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<EndpointNavigation endpoints={endpoints} selectedKey="orders" onSelect={onSelect} />);
    const list = screen.getByRole("navigation", { name: "API endpoints" });
    expect(list.textContent).toContain("Orders");
    expect(list.textContent).toContain("Invoices");
    await user.type(screen.getByRole("searchbox", { name: "Search APIs" }), "inv");
    expect(list.textContent).not.toContain("Orders");
    await user.click(screen.getByRole("button", { name: /Invoices/ }));
    expect(onSelect).toHaveBeenCalledWith(endpoints[1]);
  });
});
