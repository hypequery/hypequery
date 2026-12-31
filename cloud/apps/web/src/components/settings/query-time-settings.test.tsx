// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { QueryTimeSettings } from "./query-time-settings";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("explains the trade-off and saves a longer maximum query time", async () => {
  const fetcher = vi.fn(async () => Response.json({ maxQuerySeconds: 120 }));
  vi.stubGlobal("fetch", fetcher);
  const onSaved = vi.fn();
  const user = userEvent.setup();
  render(<QueryTimeSettings seconds={null} onSaved={onSaved} />);

  await user.click(screen.getByRole("button", { name: "About maximum query time (seconds)" }));
  expect((await screen.findByRole("tooltip")).textContent).toMatch(
    /people and AI agents wait longer.*holds your cluster longer/,
  );
  const save = screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;
  expect(save.disabled).toBe(true);

  await user.type(screen.getByLabelText("Maximum query time (seconds)"), "120");
  await user.click(save);

  await vi.waitFor(() => expect(toast.success).toHaveBeenCalledWith("Query time saved"));
  expect(fetcher).toHaveBeenCalledWith(
    "/api/clickhouse/connection",
    expect.objectContaining({ method: "PATCH", body: JSON.stringify({ maxQuerySeconds: 120 }) }),
  );
  expect(onSaved).toHaveBeenCalledWith(120);
});

it("won't send a value outside 30 to 300 seconds, and shows a refusal", async () => {
  const fetcher = vi.fn(async () =>
    Response.json(
      { error: "Your ClickHouse user's profile stops queries after 25 seconds." },
      {
        status: 409,
      },
    ),
  );
  vi.stubGlobal("fetch", fetcher);
  const user = userEvent.setup();
  render(<QueryTimeSettings seconds={60} />);
  const input = screen.getByLabelText("Maximum query time (seconds)");
  const save = screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;

  await user.clear(input);
  await user.type(input, "301");
  expect(save.disabled).toBe(true);
  expect(screen.getByText(/Enter whole seconds from 30 to 300/)).toBeTruthy();

  await user.clear(input);
  await user.type(input, "240");
  await user.click(save);
  expect((await screen.findByRole("alert")).textContent).toContain("stops queries after 25");
});
