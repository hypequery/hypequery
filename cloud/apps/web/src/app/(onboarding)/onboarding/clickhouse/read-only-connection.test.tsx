// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

import { ReadOnlyConnection } from "./read-only-connection";

const connection = {
  host: "https://clickhouse.example.com",
  database: "analytics",
  databases: ["analytics"],
  username: "reader",
  verifiedAt: "2026-12-01T00:00:00.000Z",
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("the data step for a member who can't change the connection", () => {
  it("shows the connection and continues, without a way to replace it", async () => {
    render(<ReadOnlyConnection connection={connection} />);
    expect(screen.getByText("https://clickhouse.example.com")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Change/ })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(push).toHaveBeenCalledWith("/chat");
  });

  it("continues with uploaded files, without showing the store they are in", async () => {
    render(<ReadOnlyConnection connection={{ ...connection, origin: "upload" }} />);
    expect(screen.queryByText("https://clickhouse.example.com")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(push).toHaveBeenCalledWith("/chat");
  });

  it("says who to ask when nothing is connected", () => {
    render(<ReadOnlyConnection connection={null} />);
    expect(screen.getByText(/Ask an organisation owner or admin/)).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();
  });
});
