// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { DashboardSummaryJson } from "@/lib/dashboards/client";

const push = vi.hoisted(() => vi.fn());
const createDashboard = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("@/lib/dashboards/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/dashboards/client")>()),
  createDashboard,
}));
import { DashboardsLanding } from "./dashboards-landing";
import { dashboardMeta, sharingLabel, shortName } from "./dashboard-card";

const luke = { id: "user-luke", name: "Luke Reilly" };
const sam = { id: "user-sam", name: "Sam Kim" };
/** Luke is signed in: his own dashboards are private unless `shared`; Sam's are shared. */
function summary(
  id: string,
  title: string,
  owner = luke,
  tileTypes = ["kpi", "line"],
  shared = owner !== luke,
) {
  return {
    id,
    title,
    revision: 1,
    tileTypes,
    mine: owner === luke,
    shared,
    sharedAt: shared ? "2026-10-21T10:00:00.000Z" : null,
    tags: [],
    createdBy: owner,
    updatedBy: owner,
    createdAt: "2026-10-20T10:00:00.000Z",
    updatedAt: "2026-10-27T09:00:00.000Z",
  } satisfies DashboardSummaryJson;
}
const dashboards = [
  summary("d1", "Revenue overview"),
  summary("d2", "Customer retention", sam, ["bar", "table", "area"]),
  summary("d3", "Refunds watch"),
];

function landing(props: Partial<Parameters<typeof DashboardsLanding>[0]> = {}) {
  return render(<DashboardsLanding dashboards={dashboards} canEdit {...props} />);
}
const cardTitles = () =>
  within(screen.getByRole("tabpanel"))
    .queryAllByRole("link")
    .map((link) => link.querySelector("span")?.textContent);

beforeEach(() => {
  push.mockReset();
  createDashboard.mockReset();
});
afterEach(cleanup);

describe("Dashboards landing", () => {
  it("points to chat only where the project has one", () => {
    landing({ dashboards: [] });
    expect(screen.getByText(/or ask chat/)).toBeTruthy();
    cleanup();
    landing({ dashboards: [], chat: false });
    expect(screen.queryByText(/chat/i)).toBeNull();
    expect(screen.getAllByRole("button", { name: /New dashboard/ }).length).toBeGreaterThan(0);
  });

  it("shows tags and filters by them, naming only tags on dashboards the member can open", () => {
    const tag = (id: string, name: string, restricted = false) => ({ id, name, restricted });
    const sales = tag("t1", "Sales");
    const board = tag("t2", "Board", true);
    landing({
      dashboards: [
        { ...summary("d1", "Revenue overview"), tags: [sales, board] },
        { ...summary("d3", "Refunds watch"), tags: [sales] },
        summary("d4", "Untagged"),
      ],
    });
    expect(screen.getAllByLabelText("Limited to groups:")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Filter by tag" }));
    expect(screen.getAllByRole("checkbox")).toHaveLength(2);
    fireEvent.click(screen.getByRole("checkbox", { name: "Sales" }));
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    const titles = () =>
      screen.queryAllByText(/^(Revenue overview|Refunds watch|Untagged)$/).length;
    expect(titles()).toBe(2);
  });

  it("says when a tag filter leaves none of the member's own dashboards", () => {
    const tags = [{ id: "t1", name: "Sales", restricted: false }];
    landing({
      dashboards: [
        summary("d1", "Revenue overview"),
        { ...summary("d2", "Customer retention", sam), tags },
      ],
    });
    fireEvent.click(screen.getByRole("button", { name: "Filter by tag" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Sales" }));
    expect(screen.getByText("No dashboards match.")).toBeTruthy();
  });

  it("offers no tag filter while nothing is tagged", () => {
    landing();
    expect(screen.queryByRole("button", { name: "Filter by tag" })).toBeNull();
  });

  it("opens on the member's own dashboards on Published, with no version number, linking each card", () => {
    landing();
    expect(screen.getByRole("heading", { name: "Dashboards" })).toBeTruthy();
    expect(screen.getByText(/^Built on Published\. /)).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Mine 2", selected: true })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Shared with me 1" })).toBeTruthy();
    expect(cardTitles()).toEqual(["Revenue overview", "Refunds watch"]);
    expect(screen.getByRole("link", { name: /Refunds watch/ }).getAttribute("href")).toBe(
      "/dashboards/d3",
    );
  });

  it("lists dashboards others shared under Shared with me, saying who shared them", () => {
    landing({
      dashboards: [...dashboards, summary("d4", "Board", luke, ["kpi"], true)],
    });
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Shared with me 1" }));
    expect(cardTitles()).toEqual(["Customer retention"]);
    const panel = within(screen.getByRole("tabpanel"));
    expect(panel.getByText("Shared by Sam K.")).toBeTruthy();
    // No "New dashboard" tile among someone else's.
    expect(panel.queryByRole("button", { name: /^New dashboard\s*or ask chat/ })).toBeNull();
    // The member's own shared dashboard stays under Mine, marked Shared.
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Mine 3" }));
    expect(cardTitles()).toContain("Board");
    expect(within(screen.getByRole("tabpanel")).getAllByText("Shared")).toHaveLength(1);
  });

  it("opens on Shared with me when the member has none of their own", () => {
    landing({ dashboards: [summary("d2", "Customer retention", sam)] });
    expect(screen.getByRole("tab", { name: "Shared with me 1", selected: true })).toBeTruthy();
    expect(cardTitles()).toEqual(["Customer retention"]);
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Mine 0" }));
    expect(screen.getByRole("button", { name: /^New dashboard\s*or ask chat/ })).toBeTruthy();
  });

  it("says when nothing is shared yet", () => {
    landing({ dashboards: [summary("d1", "Revenue overview")] });
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Shared with me 0" }));
    expect(screen.getByRole("status").textContent).toContain("Nothing shared with you yet.");
  });

  it("filters by title as the user searches", () => {
    landing();
    fireEvent.change(screen.getByRole("searchbox", { name: "Search dashboards" }), {
      target: { value: "RE" },
    });
    expect(cardTitles()).toEqual(["Revenue overview", "Refunds watch"]);
    expect(screen.getByRole("tab", { name: "Shared with me 1" })).toBeTruthy();
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "refund" } });
    expect(cardTitles()).toEqual(["Refunds watch"]);
    expect(screen.getByRole("tab", { name: "Mine 1" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Shared with me 0" })).toBeTruthy();
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "nothing" } });
    expect(cardTitles()).toEqual([]);
    expect(screen.getByRole("status").textContent).toContain("No dashboards match “nothing”.");
  });

  it("shows only the New dashboard card when there are none", () => {
    landing({ dashboards: [] });
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("link", { name: "Open chat" })).toBeNull();
    expect(screen.getByRole("button", { name: /^New dashboard\s*or ask chat/ })).toBeTruthy();
  });

  it("creates an empty dashboard and opens it", async () => {
    createDashboard.mockResolvedValue({ ok: true, value: { id: "new-id" } });
    landing();
    fireEvent.click(screen.getByRole("button", { name: "New dashboard" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/dashboards/new-id"));
    expect(createDashboard).toHaveBeenCalledWith({
      version: 1,
      title: "Untitled dashboard",
      tiles: [],
      filters: [],
    });
  });

  it("shows why a create failed", async () => {
    createDashboard.mockResolvedValue({ ok: false, status: 409, message: "Too many dashboards." });
    landing();
    fireEvent.click(screen.getByRole("button", { name: /^New dashboard\s*or ask chat/ }));
    expect((await screen.findByRole("alert")).textContent).toBe("Too many dashboards.");
    expect(push).not.toHaveBeenCalled();
  });

  it("hides create actions from roles that cannot edit", () => {
    landing({ canEdit: false });
    expect(screen.queryByRole("button", { name: /New dashboard/ })).toBeNull();
    expect(screen.queryByText(/start blank/)).toBeNull();
    cleanup();
    landing({ canEdit: false, dashboards: [] });
    expect(screen.queryByRole("link", { name: "Open chat" })).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("No dashboards yet.");
  });
});

describe("dashboard card meta", () => {
  const now = Date.parse("2026-10-27T10:00:00.000Z");
  it("reads like the design: tiles, person, when", () => {
    expect(dashboardMeta(summary("d", "Revenue", luke, Array(7).fill("kpi")), now)).toBe(
      "7 tiles · Luke R. · edited 1 hour ago",
    );
    expect(
      dashboardMeta({ ...summary("d", "R", sam, []), updatedAt: "2026-10-19T10:00:00Z" }, now),
    ).toBe("No tiles · Sam K. · edited Oct 19");
    expect(
      dashboardMeta(
        { ...summary("d", "R", luke, ["kpi"]), updatedAt: "2026-10-26T09:00:00Z" },
        now,
      ),
    ).toBe("1 tile · Luke R. · edited yesterday");
  });
  it("says who shared a dashboard, and marks the member's own shared ones", () => {
    expect(sharingLabel(summary("d", "R", sam))).toBe("Shared by Sam K.");
    expect(sharingLabel({ ...summary("d", "R", sam), createdBy: null })).toBe(
      "Shared by a former member",
    );
    expect(sharingLabel(summary("d", "R", luke, [], true))).toBe("Shared");
    expect(sharingLabel(summary("d", "R"))).toBeNull();
  });
  it("shortens names and tolerates missing people", () => {
    expect(shortName({ id: "a", name: "Ana" })).toBe("Ana");
    expect(shortName({ id: "a", name: "" })).toBeNull();
    expect(shortName(null)).toBeNull();
  });
});
