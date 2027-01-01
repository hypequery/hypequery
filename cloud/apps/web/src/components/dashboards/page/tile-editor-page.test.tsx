// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AnalysisDocument } from "@/lib/analyses/document";
import type { DashboardJson } from "@/lib/dashboards/client";
import type { DashboardDatasetFields } from "@/lib/dashboards/field-catalog";
import type { DashboardDatasetFilters } from "@/lib/dashboards/tile-query";
import { mayLeave } from "@/components/app/leave-request";
import { TileEditorPage } from "./tile-editor-page";

const ID = "7d0f5a52-8a43-4a43-9a3e-2b1f0a3c9d11";
const BACK = `/dashboards/${ID}?f.region=EMEA`;

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => window.location.pathname,
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  router.push.mockClear();
  router.replace.mockClear();
  router.refresh.mockClear();
});

const document: AnalysisDocument = {
  version: 1,
  title: "Revenue overview",
  tiles: [
    {
      id: "t1",
      title: "Revenue",
      dataset: "orders",
      query: { measures: ["revenue"] },
      chart: { type: "kpi", y: ["revenue"] },
    },
  ],
  filters: [],
};
const dashboard: DashboardJson = {
  id: ID,
  title: document.title,
  document,
  revision: 4,
  mine: true,
  shared: false,
  sharedAt: null,
  brokenTiles: [],
} as unknown as DashboardJson;
const fields: DashboardDatasetFields[] = [
  {
    dataset: "orders",
    label: "orders",
    measures: [{ name: "revenue", label: "Revenue", aggregation: "sum" }],
    dimensions: [],
    filters: [],
    timeField: false,
  },
];
const catalog: DashboardDatasetFilters[] = [
  { dataset: "orders", dateFilter: null, countMeasure: null, filters: [] },
];

/** Answers the preview with a row and the save with `save`; records what was saved. */
function api(save: (body: Record<string, unknown>) => Response) {
  const saves: Record<string, unknown>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      if (url === `/api/dashboards/${ID}` && init?.method === "PUT") {
        saves.push(body);
        return save(body);
      }
      return Response.json({ rows: [{ revenue: 1200 }] });
    }),
  );
  return saves;
}

const open = () =>
  render(
    <TileEditorPage
      dashboard={dashboard}
      catalog={catalog}
      fields={fields}
      tileId="t1"
      tab="data"
      view=""
      back={BACK}
    />,
  );

describe("the tile editor's own page", () => {
  it("saves the tile over the revision it opened on, then goes back", async () => {
    const user = userEvent.setup({ delay: null });
    const saves = api((body) =>
      Response.json({ dashboard: { ...dashboard, document: body.document, revision: 5 } }),
    );
    open();
    expect(screen.getByRole("link", { name: /Revenue overview/ }).getAttribute("href")).toBe(BACK);
    const title = screen.getByRole("textbox", { name: "Title" });
    await user.clear(title);
    await user.type(title, "Revenue this year");
    await user.click(screen.getByRole("button", { name: "Save tile" }));
    // Back over the history entry kept while there were changes, not beside it.
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith(BACK));
    expect(router.refresh).toHaveBeenCalled();
    expect(saves).toHaveLength(1);
    expect(saves[0]!.expectedRevision).toBe(4);
    const savedTiles = (saves[0]!.document as AnalysisDocument).tiles;
    expect(savedTiles.map((tile) => [tile.id, tile.title])).toEqual([["t1", "Revenue this year"]]);
  });

  it("stays open and says why when the dashboard changed since it opened", async () => {
    const user = userEvent.setup({ delay: null });
    api(() =>
      Response.json({ error: "Stale.", dashboard: { ...dashboard, revision: 6 } }, { status: 409 }),
    );
    open();
    await user.click(screen.getByRole("button", { name: "Save tile" }));
    expect(await screen.findByText(/The dashboard changed since this editor opened/)).toBeTruthy();
    expect(router.push).not.toHaveBeenCalled();
  });

  it("asks before leaving with changes: Discard goes back without saving", async () => {
    const user = userEvent.setup({ delay: null });
    const saves = api(() => Response.json({}));
    open();
    await user.type(screen.getByRole("textbox", { name: "Title" }), " (draft)");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(await screen.findByRole("dialog", { name: "Apply your changes?" })).toBeTruthy();
    expect(router.push).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Discard changes" }));
    expect(router.replace).toHaveBeenCalledWith(BACK);
    expect(saves).toHaveLength(0);
  });

  it("asks before leaving with changes: Apply saves them, then goes back", async () => {
    const user = userEvent.setup({ delay: null });
    const saves = api((body) =>
      Response.json({ dashboard: { ...dashboard, document: body.document, revision: 5 } }),
    );
    open();
    await user.type(screen.getByRole("textbox", { name: "Title" }), " (draft)");
    // The breadcrumb back to the dashboard asks too.
    await user.click(screen.getByRole("link", { name: /Revenue overview/ }));
    await user.click(await screen.findByRole("button", { name: "Apply changes" }));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith(BACK));
    expect((saves[0]!.document as AnalysisDocument).tiles[0]!.title).toBe("Revenue (draft)");
  });

  it("asks before a link elsewhere in the app, then goes where it was heading", async () => {
    const user = userEvent.setup({ delay: null });
    const saves = api(() => Response.json({}));
    open();
    render(<a href="/logs">Logs</a>);
    await user.type(screen.getByRole("textbox", { name: "Title" }), " (draft)");
    await user.click(screen.getByRole("link", { name: "Logs" }));
    expect(await screen.findByRole("dialog", { name: "Apply your changes?" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Discard changes" }));
    expect(router.replace).toHaveBeenCalledWith("/logs");
    expect(saves).toHaveLength(0);
  });

  it("holds the app's own buttons too, and forgets where they led once it stays", async () => {
    const user = userEvent.setup({ delay: null });
    api(() => Response.json({}));
    open();
    expect(mayLeave("/chat")).toBe(true);
    await user.type(screen.getByRole("textbox", { name: "Title" }), " (draft)");
    let left = true;
    act(() => void (left = mayLeave("/chat")));
    expect(left).toBe(false);
    await screen.findByRole("dialog", { name: "Apply your changes?" });
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(await screen.findByRole("button", { name: "Discard changes" }));
    expect(router.replace).toHaveBeenCalledWith(BACK);
  });

  it("asks when the browser's Back leaves with changes", async () => {
    const user = userEvent.setup({ delay: null });
    api(() => Response.json({}));
    open();
    await user.type(screen.getByRole("textbox", { name: "Title" }), " (draft)");
    window.dispatchEvent(new PopStateEvent("popstate"));
    expect(await screen.findByRole("dialog", { name: "Apply your changes?" })).toBeTruthy();
  });

  it("goes back without saving on Cancel", async () => {
    const user = userEvent.setup({ delay: null });
    const saves = api(() => Response.json({}));
    open();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(router.push).toHaveBeenCalledWith(BACK);
    expect(saves).toHaveLength(0);
  });
});

describe("funnel and retention tiles on the tile editor's page", () => {
  const activity: DashboardDatasetFields = {
    dataset: "activity",
    label: "activity",
    measures: [],
    dimensions: [
      { name: "userId", label: "User", type: "string", joined: false },
      { name: "eventName", label: "Event", type: "string", joined: false },
      { name: "occurredAt", label: "Occurred", type: "timestamp", joined: false },
    ],
    filters: ["eventName"],
    timeField: true,
    events: { entity: "userId", event: "eventName", time: "occurredAt", properties: ["eventName"] },
  };
  const eq = (value: string) => ({
    kind: "comparison" as const,
    operator: "eq" as const,
    left: { kind: "reference" as const, name: "eventName" },
    right: { kind: "literal" as const, value },
  });
  const funnel = {
    id: "event-1",
    title: "Activation",
    dataset: "activity",
    operation: {
      kind: "funnel" as const,
      steps: [
        { name: "signup", where: [eq("signup")] },
        { name: "query_run", where: [eq("query_run")] },
      ],
      window: "7 day",
      filters: [
        {
          kind: "comparison" as const,
          operator: "inDateRange" as const,
          left: { kind: "reference" as const, name: "occurredAt" },
          right: { kind: "literal" as const, value: "last 90 days" },
        },
      ],
    },
  };
  /** Value lists name the events; a save answers with the document it saved. */
  function events() {
    const saves: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        if (url === `/api/dashboards/${ID}` && init?.method === "PUT") {
          saves.push(body);
          return Response.json({
            dashboard: { ...dashboard, document: body.document, revision: 5 },
          });
        }
        return Response.json({ rows: [{ eventName: "signup" }, { eventName: "query_run" }] });
      }),
    );
    return saves;
  }
  const openPage = (props: { tileId: string | null; kind?: "funnel"; withFunnel?: boolean }) =>
    render(
      <TileEditorPage
        dashboard={
          {
            ...dashboard,
            document: { ...document, ...(props.withFunnel ? { eventTiles: [funnel] } : {}) },
          } as unknown as DashboardJson
        }
        catalog={[{ dataset: "activity", dateFilter: null, countMeasure: null, filters: [] }]}
        fields={[activity]}
        tileId={props.tileId}
        tab="data"
        view=""
        back={BACK}
        {...(props.kind ? { kind: props.kind } : {})}
      />,
    );

  it("adds a funnel from ?kind=funnel and saves it beside the chart tiles", async () => {
    const user = userEvent.setup({ delay: null });
    const saves = events();
    openPage({ tileId: null, kind: "funnel" });
    for (const [step, value] of [
      ["Step 1", "signup"],
      ["Step 2", "query_run"],
    ] as const) {
      await user.click(screen.getByRole("button", { name: new RegExp(`^${step}: `) }));
      await user.click(await screen.findByRole("option", { name: value }));
      await user.click(screen.getByRole("button", { name: "Done" }));
    }
    await user.click(screen.getByRole("button", { name: "Add tile" }));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith(BACK));
    const saved = saves[0]!.document as AnalysisDocument;
    expect(saves[0]!.expectedRevision).toBe(4);
    expect(saved.tiles).toEqual(document.tiles);
    expect(saved.eventTiles).toEqual([
      expect.objectContaining({ dataset: "activity", operation: funnel.operation }),
    ]);
  });

  it("changes a saved funnel in place", async () => {
    const user = userEvent.setup({ delay: null });
    const saves = events();
    openPage({ tileId: "event-1", withFunnel: true });
    expect(screen.getByRole("button", { name: "Step 1: signup" })).toBeTruthy();
    const window = screen.getByRole("spinbutton", { name: "Window" });
    await user.clear(window);
    await user.type(window, "2");
    await user.click(screen.getByRole("button", { name: "Save tile" }));
    await waitFor(() => expect(saves).toHaveLength(1));
    expect((saves[0]!.document as AnalysisDocument).eventTiles).toEqual([
      { ...funnel, operation: { ...funnel.operation, window: "2 day" } },
    ]);
  });
});
