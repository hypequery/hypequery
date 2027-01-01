// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { QueryHistoryPanel } from "./query-history-panel";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it("requires explicit consent save and explicit scan, with no read on mount", async () => {
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/clickhouse/query-history")
      return Response.json({
        consent: { enabled: init?.method === "PATCH", revision: 1, serviceAccounts: [] },
        canManage: true,
      });
    if (init?.method === "POST")
      return Response.json({
        revision: 3,
        report: {
          status: "skipped",
          reason: "Unavailable",
          scope: {},
          coverage: { retention: "unknown" },
          usage: [],
          conventions: [],
          patterns: [],
        },
      });
    return Response.json({ revision: 2, report: null });
  });
  vi.stubGlobal("fetch", fetcher);
  const user = userEvent.setup();
  render(<QueryHistoryPanel draftId="draft" />);
  const checkbox = await screen.findByRole("checkbox");
  await vi.waitFor(() => expect((checkbox as HTMLInputElement).disabled).toBe(false));
  expect(fetcher.mock.calls.every(([, init]) => init?.method !== "POST")).toBe(true);
  // Ticking it saves the consent at once; nothing is read until asked.
  await user.click(checkbox);
  await vi.waitFor(() =>
    expect(fetcher.mock.calls.some(([, init]) => init?.method === "PATCH")).toBe(true),
  );
  await vi.waitFor(() =>
    expect(
      (screen.getByRole("button", { name: "Inspect recent queries" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false),
  );
  await user.click(screen.getByRole("button", { name: "Inspect recent queries" }));
  expect(await screen.findByText("Unavailable")).toBeTruthy();
  expect(fetcher.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
});
it("keeps admin-only consent controls disabled for developers", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        consent: { enabled: false, revision: 0, serviceAccounts: [] },
        canManage: false,
      }),
    ),
  );
  render(<QueryHistoryPanel />);
  expect(await screen.findByText("Ask an admin to change this setting.")).toBeTruthy();
  expect((screen.getByRole("checkbox") as HTMLInputElement).disabled).toBe(true);
});
it("locks consent while inspecting, and doesn't show a save as inspecting", async () => {
  let finishInspect!: () => void;
  let finishSave!: () => void;
  const report = {
    status: "skipped",
    reason: "Unavailable",
    scope: {},
    coverage: { retention: "unknown" },
    usage: [],
    conventions: [],
    patterns: [],
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/api/clickhouse/query-history" && init?.method === "PATCH") {
        await new Promise<void>((done) => (finishSave = done));
        return Response.json({
          consent: { enabled: false, revision: 2, serviceAccounts: [] },
          canManage: true,
        });
      }
      if (url === "/api/clickhouse/query-history")
        return Response.json({
          consent: { enabled: true, revision: 1, serviceAccounts: [] },
          canManage: true,
        });
      if (init?.method === "POST") {
        await new Promise<void>((done) => (finishInspect = done));
        return Response.json({ revision: 3, report });
      }
      return Response.json({ revision: 2, report: null });
    }),
  );
  const user = userEvent.setup();
  render(<QueryHistoryPanel draftId="draft" />);
  const checkbox = (await screen.findByRole("checkbox")) as HTMLInputElement;
  const inspect = () =>
    screen.getByRole("button", { name: /Inspect recent queries|Inspecting/ }) as HTMLButtonElement;
  await vi.waitFor(() => expect(inspect().disabled).toBe(false));
  await user.click(inspect());
  expect(checkbox.disabled).toBe(true);
  finishInspect();
  expect(await screen.findByText("Unavailable")).toBeTruthy();
  expect(checkbox.disabled).toBe(false);
  await user.click(checkbox);
  expect(inspect().textContent).not.toContain("Inspecting");
  expect(inspect().disabled).toBe(true);
  finishSave();
  await vi.waitFor(() => expect(toast.success).toHaveBeenCalledWith("Turned off and cleared"));
});
