// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const mocks = vi.hoisted(() => ({
  readDashboardView: vi.fn(),
  views: [] as Array<{ id: string; revision: number; entering: string[] }>,
}));

vi.mock("@/lib/dashboards/client", () => ({ readDashboardView: mocks.readDashboardView }));
// The real view is covered by its own tests; here only what the pane hands it.
vi.mock("@/components/dashboards/page/dashboard-view", () => ({
  DashboardView: (props: {
    initial: { id: string; revision: number };
    enteringTiles?: ReadonlyMap<string, number>;
    headerActions?: React.ReactNode;
  }) => {
    mocks.views.push({
      id: props.initial.id,
      revision: props.initial.revision,
      entering: [...(props.enteringTiles?.keys() ?? [])],
    });
    return (
      <div data-testid="dashboard">
        {props.initial.revision}
        {props.headerActions}
      </div>
    );
  },
}));

import { DashboardPane } from "./dashboard-pane";

const view = (revision: number, tiles: string[]) => ({
  ok: true,
  value: {
    dashboard: {
      id: "d1",
      revision,
      mine: true,
      document: { tiles: tiles.map((id) => ({ id })) },
    },
    catalog: [],
    fields: [],
    datasets: [],
    theme: null,
    canEdit: true,
  },
});

afterEach(cleanup);
beforeEach(() => {
  vi.clearAllMocks();
  mocks.views = [];
});

describe("the dashboard side pane", () => {
  it("shows a dashboard taking shape while the assistant builds it", () => {
    render(<DashboardPane target={{ id: null }} onClose={() => {}} />);
    expect(screen.getByRole("status", { name: "Building a dashboard" })).toBeTruthy();
    expect(mocks.readDashboardView).not.toHaveBeenCalled();
  });

  it("shows the dashboard, then fades in only the tiles each revision adds", async () => {
    mocks.readDashboardView.mockResolvedValueOnce(view(1, ["a", "b"]));
    const { rerender } = render(
      <DashboardPane target={{ id: "d1", revision: 1 }} onClose={() => {}} />,
    );
    await screen.findByTestId("dashboard");
    expect(mocks.views.at(-1)).toEqual({ id: "d1", revision: 1, entering: ["a", "b"] });

    mocks.readDashboardView.mockResolvedValueOnce(view(2, ["a", "b", "c"]));
    rerender(<DashboardPane target={{ id: "d1", revision: 2 }} onClose={() => {}} />);
    await waitFor(() => expect(mocks.views.at(-1)?.revision).toBe(2));
    expect(mocks.views.at(-1)?.entering).toEqual(["c"]);
  });

  it("keeps the last revision on screen and says so when the next one fails", async () => {
    mocks.readDashboardView.mockResolvedValueOnce(view(1, ["a"]));
    const { rerender } = render(
      <DashboardPane target={{ id: "d1", revision: 1 }} onClose={() => {}} />,
    );
    await screen.findByTestId("dashboard");
    mocks.readDashboardView.mockResolvedValueOnce({ ok: false, status: 503, message: "Busy." });
    rerender(<DashboardPane target={{ id: "d1", revision: 2 }} onClose={() => {}} />);
    expect((await screen.findByRole("alert")).textContent).toContain("latest version didn't load");
    expect(screen.getByTestId("dashboard").textContent).toContain("1");
    mocks.readDashboardView.mockResolvedValueOnce(view(2, ["a"]));
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(mocks.views.at(-1)?.revision).toBe(2));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says why it couldn't load, retries, and closes", async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    mocks.readDashboardView.mockResolvedValueOnce({ ok: false, status: 404, message: "Gone." });
    render(<DashboardPane target={{ id: "d1", revision: 1 }} onClose={onClose} />);
    expect((await screen.findByRole("alert")).textContent).toContain("Gone.");
    mocks.readDashboardView.mockResolvedValueOnce(view(1, []));
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByTestId("dashboard");
    await user.click(screen.getByRole("button", { name: "Close dashboard" }));
    expect(onClose).toHaveBeenCalled();
  });
});
