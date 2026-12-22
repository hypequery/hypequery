// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { RouteError } from "./route-error";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("RouteError", () => {
  it("shows the reference, never the error's own message, and retries", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const reset = vi.fn();
    const error = Object.assign(new Error("relation secret_table does not exist"), {
      digest: "1234567890",
    });

    render(<RouteError error={error} reset={reset} />);

    expect(screen.getByRole("heading", { name: "This page could not be shown" })).toBeDefined();
    expect(screen.getByText("1234567890")).toBeDefined();
    expect(screen.queryByText(/secret_table/)).toBeNull();
    expect(screen.getByRole("link", { name: "Go to the start" }).getAttribute("href")).toBe("/");

    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(reset).toHaveBeenCalledTimes(1);
  });

  it("leaves the reference out when there is none", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    render(<RouteError error={new Error("boom")} reset={() => {}} />);
    expect(screen.queryByText(/Reference/)).toBeNull();
  });
});
