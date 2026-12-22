import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ handleMemberExecuteRequest: vi.fn() }));
vi.mock("@/lib/gateway/execute-handler", () => ({
  handleMemberExecuteRequest: mocks.handleMemberExecuteRequest,
}));

import { runSavedEventTile } from "./event-tiles";
import { memberRunQuery } from "./member-query";

/** AN-V3: saved funnel and retention tiles, and the member path they run on. */

const operation = { kind: "funnel", steps: [], window: "7 day", filters: [] };
const tile = { id: "event-1", title: "Funnel", dataset: "activity", operation };
const dashboard = {
  document: { version: 1, title: "D", tiles: [], filters: [], eventTiles: [tile] },
} as never;
const deployment = {
  datasets: [
    {
      name: "activity",
      endpoint: { path: "/activity", tenant: { kind: "not-required" } },
      tenant: { kind: "not-required" },
    },
    {
      name: "accounts",
      endpoint: { path: "/accounts", tenant: { kind: "required" } },
      tenant: { kind: "required", field: "tenant_id" },
    },
  ],
};
const active = { deployment, activationRevision: "a".repeat(64) } as never;

describe("saved event tiles", () => {
  it("run the tile the server reads, as the viewer", async () => {
    const run = vi.fn(async () => ({
      ok: true as const,
      rows: [{ step: "a" }],
      requestId: "req-9",
    }));
    const response = await runSavedEventTile({
      dashboard,
      tileId: "event-1",
      role: "viewer",
      active,
      run,
    });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ rows: [{ step: "a" }] });
    expect(response.headers.get("x-hypequery-request-id")).toBe("req-9");
    expect(run).toHaveBeenCalledWith("activity", operation);
  });

  it("404 a tile the dashboard doesn't have, or a dashboard the viewer can't see", async () => {
    const run = vi.fn();
    expect(
      (await runSavedEventTile({ dashboard, tileId: "nope", role: "viewer", active, run })).status,
    ).toBe(404);
    expect(
      (await runSavedEventTile({ dashboard: null, tileId: "event-1", role: "viewer", active, run }))
        .status,
    ).toBe(404);
    expect(run).not.toHaveBeenCalled();
  });

  it("refuse a dataset the viewer can't query", async () => {
    const run = vi.fn();
    const scoped = {
      document: {
        ...(dashboard as { document: object }).document,
        eventTiles: [{ ...tile, dataset: "accounts" }],
      },
    } as never;
    const response = await runSavedEventTile({
      dashboard: scoped,
      tileId: "event-1",
      role: "viewer",
      active,
      run,
    });
    expect(response.status).toBe(404);
    expect(run).not.toHaveBeenCalled();
  });
});

describe("the member path", () => {
  it("sends a funnel or retention to the dataset's events route, and a query to its execute route", async () => {
    mocks.handleMemberExecuteRequest.mockResolvedValue(Response.json({ data: [] }));
    const run = memberRunQuery({
      request: new Request("https://cloud.hypequery.com/api/assistant/answers"),
      member: { userId: "user-1" },
      target: { project: "acme", environment: "production" } as never,
      readActive: async () => active,
    });
    await run("activity", operation);
    await run("activity", { measures: ["events"] });
    const [eventCall, queryCall] = mocks.handleMemberExecuteRequest.mock.calls;
    expect(eventCall![2]).toMatchObject({ operation: "events" });
    expect(await (eventCall![0] as Request).json()).toEqual(operation);
    expect(queryCall![2]).not.toHaveProperty("operation");
  });
});
