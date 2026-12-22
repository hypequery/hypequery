import { EmbedClient } from "@hypequery/embed/internal/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  handleAnalysesRequest: vi.fn(),
  handleEmbedTileRequest: vi.fn(),
}));
vi.mock("@/lib/analyses/handler", () => ({ handleAnalysesRequest: mocks.handleAnalysesRequest }));
vi.mock("@/lib/embed-chat/tile-handler", () => ({
  handleEmbedTileRequest: mocks.handleEmbedTileRequest,
}));

import { liveGatewayTarget } from "@/lib/endpoints/route-target";
import { POST as dashboards } from "./dashboards/[[...path]]/route";
import { POST as draftTile } from "./tiles/query/route";

const BASE = "https://app.example.com/api/gateway/acme";
const view = { view: { filters: [] } };

/** The SDK, its requests served by the app-origin routes as Next would route them. */
const client = new EmbedClient({
  baseUrl: BASE,
  getToken: async () => "hqemb_v1_token",
  fetch: async (input, init) => {
    const request = new Request(input, init);
    const path = new URL(request.url).pathname.replace("/api/gateway/acme/embed/", "").split("/");
    if (path.join("/") === "tiles/query")
      return draftTile(request, { params: Promise.resolve({ project: "acme" }) });
    if (path[0] === "dashboards")
      return dashboards(request, {
        params: Promise.resolve({ project: "acme", path: path.slice(1).map(decodeURIComponent) }),
      });
    return new Response(null, { status: 404 });
  },
});

describe("embedded dashboard tiles on the app's origin", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.handleEmbedTileRequest.mockImplementation(async () =>
      Response.json({ rows: [], notes: [] }),
    );
    mocks.handleAnalysesRequest.mockImplementation(async () => Response.json({ dashboard: {} }));
  });

  it("runs a saved tile where the SDK asks for it", async () => {
    await client.runDashboardTile("d1", "t_1", view);

    expect(mocks.handleEmbedTileRequest).toHaveBeenCalledWith(
      expect.any(Request),
      liveGatewayTarget("acme"),
      { kind: "saved", dashboardId: "d1", tileId: "t_1" },
    );
    expect(mocks.handleAnalysesRequest).not.toHaveBeenCalled();
  });

  it("runs an unsaved tile where the SDK asks for it", async () => {
    await client.runDraftTile({} as never, view);

    expect(mocks.handleEmbedTileRequest).toHaveBeenCalledWith(
      expect.any(Request),
      liveGatewayTarget("acme"),
      { kind: "draft" },
    );
  });

  it("leaves every other dashboard path to the dashboards handler", async () => {
    for (const path of [["d1"], ["d1", "tiles", "t_1"], ["d1", "copy"]])
      await dashboards(new Request(`${BASE}/embed/dashboards/${path.join("/")}`), {
        params: Promise.resolve({ project: "acme", path }),
      });

    expect(mocks.handleEmbedTileRequest).not.toHaveBeenCalled();
    expect(mocks.handleAnalysesRequest).toHaveBeenCalledTimes(3);
  });
});
