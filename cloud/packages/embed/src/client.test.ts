import { describe, expect, it, vi } from "vitest";
import { EmbedClient } from "./client";
import { EmbedRequestError } from "./protocol";

function ndjson(lines: unknown[]) {
  const body = lines.map((line) => JSON.stringify(line)).join("\n");
  const encoder = new TextEncoder();
  // Split mid-line to prove buffering across chunks.
  const middle = Math.floor(body.length / 2);
  return new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(body.slice(0, middle)));
        controller.enqueue(encoder.encode(body.slice(middle)));
        controller.close();
      },
    }),
    { headers: { "content-type": "application/x-ndjson" } },
  );
}

describe("embed client", () => {
  it("sends the host's token, refreshing it before expiry and once after a 401", async () => {
    let minted = 0;
    const getToken = vi.fn(async () => ({
      token: `t${++minted}`,
      expiresAt: Date.now() + 10 * 60_000,
    }));
    const seen: string[] = [];
    const fetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const auth = new Headers(init?.headers).get("authorization")!;
      seen.push(auth);
      return auth === "Bearer t1" && seen.length === 2
        ? new Response("{}", { status: 401 })
        : Response.json({ threads: [] });
    });
    const client = new EmbedClient({ baseUrl: "https://acme.hypequery.app/", getToken, fetch });
    await client.listThreads();
    await client.listThreads();
    expect(seen).toEqual(["Bearer t1", "Bearer t1", "Bearer t2"]);
    expect(fetch.mock.calls[0]![0]).toBe("https://acme.hypequery.app/embed/threads");
  });

  it("refreshes a token that's about to expire, and shares one refresh between callers", async () => {
    const getToken = vi.fn(async () => ({ token: "t", expiresAt: Date.now() + 30_000 }));
    const client = new EmbedClient({
      baseUrl: "https://x.test",
      getToken,
      fetch: async () => Response.json({ threads: [] }),
    });
    await Promise.all([client.listThreads(), client.listThreads()]);
    expect(getToken).toHaveBeenCalledTimes(1);
    await client.listThreads();
    // Within the one-minute margin, so it fetches a new one.
    expect(getToken).toHaveBeenCalledTimes(2);
  });

  it("reads an expiry in seconds (a JWT's exp), and keeps a token whose expiry it can't read", async () => {
    for (const expiresAt of [Math.floor(Date.now() / 1_000) + 600, "soon"]) {
      const getToken = vi.fn(async () => ({ token: "t", expiresAt }));
      const client = new EmbedClient({
        baseUrl: "https://x.test",
        getToken,
        fetch: async () => Response.json({ threads: [] }),
      });
      await client.listThreads();
      await client.listThreads();
      expect(getToken).toHaveBeenCalledTimes(1);
    }
  });

  it("streams a turn's events across chunk boundaries", async () => {
    const client = new EmbedClient({
      baseUrl: "https://x.test",
      getToken: async () => "t",
      fetch: async () =>
        ndjson([
          { type: "activity", label: "Thinking" },
          { type: "text", delta: "Hi" },
          { type: "done" },
        ]),
    });
    const events = [];
    for await (const event of client.sendMessage("thread-1", "hello")) events.push(event);
    expect(events).toEqual([
      { type: "activity", label: "Thinking" },
      { type: "text", delta: "Hi" },
      { type: "done" },
    ]);
  });

  it("turns error responses into typed errors with the server's code", async () => {
    const client = new EmbedClient({
      baseUrl: "https://x.test",
      getToken: async () => "t",
      fetch: async () =>
        Response.json(
          {
            error: { code: "HQ_CLOUD_EMBED_USAGE_LIMIT", message: "Limit", limit: "tenant-tokens" },
          },
          { status: 429, headers: { "Retry-After": "3600", "X-Hypequery-Request-Id": "req_1" } },
        ),
    });
    const send = client.sendMessage("thread-1", "q");
    await expect(send.next()).rejects.toMatchObject({
      code: "HQ_CLOUD_EMBED_USAGE_LIMIT",
      status: 429,
      info: { limit: "tenant-tokens", retryAfterSeconds: 3_600, requestId: "req_1" },
    });
    await expect(client.runQuery("shipments", { measures: ["x"] })).rejects.toBeInstanceOf(
      EmbedRequestError,
    );
  });

  it("uses dashboard routes and dashboard-shaped payloads", async () => {
    const seen: Array<{ url: string; method: string }> = [];
    const dashboard = {
      id: "dashboard/1",
      title: "Revenue",
      document: { version: 1 as const, title: "Revenue", tiles: [], filters: [] },
      revision: 2,
      access: "owner",
      sharedAt: null,
      brokenTiles: [],
      brokenFilters: [],
    };
    const client = new EmbedClient({
      baseUrl: "https://x.test",
      getToken: async () => "t",
      fetch: async (input, init) => {
        const url = String(input);
        seen.push({ url, method: init?.method ?? "GET" });
        if (url.endsWith("/tiles/tile%2F1/query")) return Response.json({ rows: [] });
        if (url.endsWith("/embed/dashboards?scope=shared"))
          return Response.json({ dashboards: [] });
        return Response.json({ dashboard });
      },
    });

    await expect(client.listDashboards("shared")).resolves.toEqual([]);
    await expect(client.getDashboard("dashboard/1")).resolves.toEqual(dashboard);
    await expect(client.saveDashboard("dashboard/1", dashboard.document, 2)).resolves.toEqual(
      dashboard,
    );
    await client.runDashboardTile("dashboard/1", "tile/1", {});

    expect(seen).toEqual([
      { url: "https://x.test/embed/dashboards?scope=shared", method: "GET" },
      { url: "https://x.test/embed/dashboards/dashboard%2F1", method: "GET" },
      { url: "https://x.test/embed/dashboards/dashboard%2F1", method: "PUT" },
      {
        url: "https://x.test/embed/dashboards/dashboard%2F1/tiles/tile%2F1/query",
        method: "POST",
      },
    ]);
  });
});
