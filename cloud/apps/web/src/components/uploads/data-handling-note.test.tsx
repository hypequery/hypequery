// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { DataHandlingNote } from "./data-handling-note";

afterEach(cleanup);

const trigger = () => screen.getByRole("button", { name: /How your data is handled/ });

describe("DataHandlingNote", () => {
  it("opens on focus and closes on blur", async () => {
    const user = userEvent.setup();
    render(<DataHandlingNote region={null} />);
    await user.tab();
    expect((await screen.findByRole("tooltip")).textContent).toMatch(/hosted ClickHouse/);
    await user.tab();
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("opens on hover", async () => {
    render(<DataHandlingNote region={null} />);
    fireEvent.pointerEnter(trigger(), { pointerType: "mouse" });
    expect((await screen.findByRole("tooltip")).textContent).toMatch(/only this project/);
    expect(trigger().getAttribute("data-state")).toBe("open");
  });

  it("stays open after a click, and Escape closes it", async () => {
    const user = userEvent.setup();
    render(<DataHandlingNote region="Frankfurt" />);
    await user.click(trigger());
    expect((await screen.findByRole("tooltip")).textContent).toMatch(/in Frankfurt/);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("tooltip")).toBeNull();
  });
});
