// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { DashboardCacheSettings } from "./dashboard-cache-settings";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("saves 0 as always fresh, and blank as the default", async () => {
  const sent: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      sent.push(JSON.parse(String(init?.body)));
      return Response.json({ ok: true });
    }),
  );
  const user = userEvent.setup();
  render(<DashboardCacheSettings seconds={null} canManage />);
  const input = screen.getByLabelText("Keep tile results for (seconds)");
  await user.type(input, "0");
  await user.click(screen.getByRole("button", { name: "Save" }));
  await vi.waitFor(() => expect(toast.success).toHaveBeenCalledWith("Cache time saved"));
  await user.clear(input);
  await user.click(screen.getByRole("button", { name: "Save" }));
  await vi.waitFor(() => expect(toast.success).toHaveBeenCalledTimes(2));
  expect(sent).toEqual([{ seconds: 0 }, { seconds: null }]);
});

it("is read-only for a member who can't change it", () => {
  render(<DashboardCacheSettings seconds={120} canManage={false} />);
  expect(screen.getByLabelText("Keep tile results for (seconds)")).toHaveProperty("disabled", true);
  expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
});
