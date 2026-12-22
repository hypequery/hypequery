// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ConnectClient } from "./connect-client";

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function open(saved: Response) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => saved),
  );
  render(<ConnectClient token="hqcl_x" project="Analytics" organization="Acme" />);
}

describe("ConnectClient", () => {
  it("offers no Back when the project has no connection to go back to", async () => {
    open(Response.json({ error: "none" }, { status: 404 }));
    await screen.findByRole("button", { name: "Save connection" });
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
  });

  it("goes back from replacing a connection to the saved one", async () => {
    const user = userEvent.setup();
    open(
      Response.json({
        connection: {
          host: "https://ch.example.com:8443",
          database: "default",
          databases: ["default"],
          username: "reader",
        },
      }),
    );
    await user.click(await screen.findByRole("button", { name: /Replace|Change|Edit/ }));
    await user.click(await screen.findByRole("button", { name: "Back" }));
    expect(screen.queryByRole("button", { name: "Save connection" })).toBeNull();
  });
});
