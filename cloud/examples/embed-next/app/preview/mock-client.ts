import {
  EmbedRequestError,
  type DashboardDocument,
  type DashboardTile,
  type DatasetQuery,
  type EmbedCatalog,
  type EmbedClient,
  type QueryFilter,
  type Row,
  type TileResult,
  type StoredDashboard,
  type ThreadItem,
  type ThreadSummary,
  type TurnEvent,
  tileFromAnswer,
} from "@hypequery/embed/internal/react";
import { tileQuery } from "@hypequery/embed/internal/dashboard";

/**
 * A stand-in for EmbedClient with canned replies and generated rows, so the
 * chat, answer controls, threads and dashboards can be tried without a
 * hypequery project. Nothing here talks to a server; it all lives in memory.
 */

const CARRIERS = ["DHL", "UPS", "FedEx", "USPS"];
const REGIONS = ["EMEA", "North America", "APAC"];
/** The last six months, this one included, so relative date ranges always find rows. */
const MONTHS = Array.from({ length: 6 }, (_, index) => {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 5 + index, 1))
    .toISOString()
    .slice(0, 10);
});

/** The filters a dashboard on shipments can share, and the one its date range bounds. */
const SHIPMENT_FILTERS = {
  dataset: "shipments",
  dateFilter: "shipped",
  filters: [
    {
      name: "carrier",
      label: "Carrier",
      operators: ["eq", "neq", "in", "notIn"],
      type: "string",
      field: "carrier",
    },
    { name: "region", label: "Region", operators: ["eq", "in"], type: "string", field: "region" },
    {
      name: "shipped",
      label: "Ship date",
      operators: ["gte", "lt"],
      type: "timestamp",
      field: null,
    },
  ],
  countMeasure: "shipments",
} as const satisfies NonNullable<EmbedCatalog["dashboard"]>["filters"][number];

const catalog = (allowExport: boolean): EmbedCatalog => ({
  datasets: [
    {
      name: "shipments",
      description: "Every shipment and how it was delivered.",
      timeDimension: "shipped_at",
      dimensions: [
        {
          name: "carrier",
          label: "Carrier",
          type: "string",
          groupable: true,
          filterable: true,
          time: false,
        },
        {
          name: "region",
          label: "Region",
          type: "string",
          groupable: true,
          filterable: true,
          time: false,
        },
        {
          name: "shipped_at",
          label: "Ship date",
          type: "timestamp",
          groupable: true,
          filterable: true,
          time: true,
        },
      ],
      measures: [
        {
          name: "shipments",
          label: "Shipments",
          format: { kind: "number", decimals: 0 },
          additive: true,
        },
        { name: "onTimeRate", label: "On-time rate", format: { kind: "percent" }, additive: false },
        { name: "avgDays", label: "Avg. delivery days", additive: false },
        {
          name: "revenue",
          label: "Revenue",
          format: { kind: "currency", currency: "USD" },
          additive: true,
        },
      ],
      filters: [
        {
          name: "carrier",
          label: "Carrier",
          type: "string",
          operators: ["eq", "neq", "in", "notIn"],
        },
        { name: "region", label: "Region", type: "string", operators: ["eq", "in"] },
        {
          name: "shipped",
          label: "Ship date",
          type: "timestamp",
          operators: ["gte", "lt", "between"],
        },
      ],
    },
  ],
  // What the dashboard tile editor and filter bar offer, as the server sends it.
  dashboard: {
    fields: [
      {
        dataset: "shipments",
        label: "Shipments",
        description: "Every shipment and how it was delivered.",
        measures: [
          { name: "shipments", label: "Shipments", format: { kind: "number", decimals: 0 } },
          { name: "onTimeRate", label: "On-time rate", format: { kind: "percent" } },
          { name: "avgDays", label: "Avg. delivery days" },
          { name: "revenue", label: "Revenue", format: { kind: "currency", currency: "USD" } },
        ],
        dimensions: [
          { name: "carrier", label: "Carrier", type: "string", joined: false },
          { name: "region", label: "Region", type: "string", joined: false },
          { name: "shipped_at", label: "Ship date", type: "timestamp", joined: false },
        ],
        filters: ["carrier", "region", "shipped"],
        timeField: true,
      },
    ],
    filters: [SHIPMENT_FILTERS],
  },
  permissions: {
    starterPrompts: ["How is our on-time rate trending?", "Which carriers are slowest?"],
    allowExport,
    showQuery: true,
  },
});

/** Every public member of the client, so a new one fails the typecheck until it is mocked. */
type ClientSurface = Pick<EmbedClient, keyof EmbedClient>;

/** A stable pseudo-random number in [0, 1) for a key, so rows don't jump between queries. */
function noise(key: string) {
  let hash = 2166136261;
  for (const char of key) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return ((hash >>> 0) % 1000) / 1000;
}

function value(measure: string, key: string) {
  const n = noise(`${measure}|${key}`);
  if (measure === "shipments") return Math.round(800 + n * 2400);
  if (measure === "onTimeRate") return 0.82 + n * 0.15;
  if (measure === "avgDays") return Math.round((1.8 + n * 3) * 10) / 10;
  if (measure === "revenue") return Math.round(40_000 + n * 160_000);
  return null;
}

const listValues = (filter: QueryFilter) => {
  const literal = filter.right.value;
  return literal !== null && typeof literal === "object" ? literal.$hypequery.values : [literal];
};

/** A filter as a tile's query carries it: a comparison, or a group of them. */
type Condition =
  | QueryFilter
  | { readonly kind: "logical"; readonly operator: "and" | "or"; readonly operands: Condition[] }
  | { readonly kind: "logical"; readonly operator: "not"; readonly operand: Condition };

/** Whether a row meets a filter; null when the row isn't split by the filter's field. */
function matches(filter: Condition, row: Record<string, string>): boolean | null {
  if (filter.kind === "logical") {
    if (filter.operator === "not") {
      const result = matches(filter.operand, row);
      return result === null ? null : !result;
    }
    const results = filter.operands.map((operand) => matches(operand, row));
    const decided = filter.operator === "or";
    if (results.includes(decided)) return decided;
    return results.includes(null) ? null : !decided;
  }
  const field = filter.left.name;
  if (field === "shipped") {
    const month = row.period ?? row.shipped_at;
    if (!month) return null;
    const bound = String(listValues(filter)[0]);
    return filter.operator === "lt" ? month < bound : month >= bound.slice(0, 7);
  }
  const value = row[field];
  if (value === undefined) return null;
  const listed = listValues(filter).map(String).includes(value);
  return filter.operator === "neq" || filter.operator === "notIn" ? !listed : listed;
}

/** Rows for any query on the sample dataset: every dimension crossed, filtered, sorted, cut. */
function rowsFor(query: DatasetQuery): Row[] {
  const axes: [string, string[]][] = [];
  if (query.by) axes.push(["period", MONTHS]);
  for (const dimension of query.dimensions ?? [])
    axes.push([
      dimension,
      dimension === "carrier" ? CARRIERS : dimension === "region" ? REGIONS : MONTHS,
    ]);
  let combos: Record<string, string>[] = [{}];
  for (const [name, values] of axes)
    combos = combos.flatMap((combo) => values.map((option) => ({ ...combo, [name]: option })));
  for (const filter of (query.filters ?? []) as Condition[])
    combos = combos.filter((combo) => matches(filter, combo) !== false);
  // A filter on a field the rows don't split by still changes the totals.
  const scope = JSON.stringify(query.filters ?? []);
  let rows: Row[] = combos.map((combo) => ({
    ...combo,
    ...Object.fromEntries(
      (query.measures ?? []).map((measure) => [
        measure,
        value(measure, JSON.stringify(combo) + scope),
      ]),
    ),
  }));
  const order = query.orderBy?.[0];
  if (order)
    rows = [...rows].sort((a, b) => {
      const left = a[order.field] as number | string;
      const right = b[order.field] as number | string;
      return (left < right ? -1 : left > right ? 1 : 0) * (order.direction === "asc" ? 1 : -1);
    });
  return query.limit ? rows.slice(0, query.limit) : rows;
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException("Aborted", "AbortError"));
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    });
  });

function reply(text: string): TurnEvent[] {
  const carriers = /carrier|slow/i.test(text);
  const words = (
    carriers
      ? "Here are average delivery days by carrier. Use Adjust to change the measure or the split."
      : "Here is the on-time rate by month. Use Adjust to change the grain, range or filters."
  ).split(" ");
  return [
    { type: "activity", label: "Running a query" },
    {
      type: "answer",
      answerId: crypto.randomUUID(),
      title: carriers ? "Average delivery days by carrier" : "On-time rate by month",
      dataset: "shipments",
      query: carriers
        ? { measures: ["avgDays"], dimensions: ["carrier"] }
        : { measures: ["onTimeRate"], by: "month" },
      chart: carriers
        ? {
            type: "bar",
            x: "carrier",
            y: ["avgDays"],
            labels: { carrier: "Carrier", avgDays: "Avg. delivery days" },
          }
        : {
            type: "line",
            x: "period",
            y: ["onTimeRate"],
            format: { kind: "percent" },
            labels: { onTimeRate: "On-time rate" },
          },
      rowCount: carriers ? 4 : 6,
    },
    ...words.map((word, index) => ({ type: "text" as const, delta: (index ? " " : "") + word })),
    { type: "done" },
  ];
}

/** An answer as the thread keeps it. */
function stored(event: Extract<TurnEvent, { type: "answer" }>): ThreadItem {
  const { answerId, title, dataset, query, chart } = event;
  return { kind: "answer", answerId, title, dataset, query, chart };
}

const SAMPLE_ANALYSIS: DashboardDocument = {
  version: 1,
  title: "Carrier performance",
  description: "How each carrier is doing in EMEA, re-run live on every open.",
  tiles: [
    {
      id: "kpi-shipments",
      title: "Shipments",
      dataset: "shipments",
      query: { measures: ["shipments"] },
      chart: { type: "kpi", y: ["shipments"], labels: { shipments: "Shipments" } },
    },
    {
      id: "kpi-on-time",
      title: "On-time rate",
      dataset: "shipments",
      query: { measures: ["onTimeRate"] },
      chart: { type: "kpi", y: ["onTimeRate"], format: { kind: "percent" } },
    },
    {
      id: "trend",
      title: "Shipments by month and carrier",
      dataset: "shipments",
      query: { measures: ["shipments"], dimensions: ["carrier"], by: "month" },
      chart: {
        type: "line",
        x: "period",
        y: ["shipments"],
        series: "carrier",
        labels: { carrier: "Carrier", shipments: "Shipments" },
      },
    },
    {
      id: "retired",
      title: "Damage rate",
      dataset: "shipments",
      query: { measures: ["damageRate"] },
      chart: { type: "kpi", y: ["damageRate"] },
    },
  ],
  filters: [{ filter: "region", operator: "eq", value: "EMEA" }],
  dateRange: { preset: "last-90-days" },
};

/** The chats and dashboards a preview holds, apart from the client that serves them. */
export type PreviewData = ReturnType<typeof previewData>;

export function previewData() {
  const day = 86_400_000;
  type MockThread = { -readonly [K in keyof ThreadSummary]: ThreadSummary[K] } & {
    items: ThreadItem[];
  };
  const threads = new Map<string, MockThread>([
    [
      "sample-1",
      {
        id: "sample-1",
        title: "Which carriers are slowest?",
        lastActivityAt: new Date(Date.now() - day).toISOString(),
        items: [
          { kind: "user", text: "Which carriers are slowest?" },
          ...reply("carrier").flatMap((event) => (event.type === "answer" ? [stored(event)] : [])),
          { kind: "assistant", text: "USPS and FedEx take longest on average." },
        ],
      },
    ],
    [
      "sample-2",
      {
        id: "sample-2",
        title: "Revenue in EMEA",
        lastActivityAt: new Date(Date.now() - 9 * day).toISOString(),
        items: [
          { kind: "user", text: "Revenue in EMEA this quarter?" },
          { kind: "assistant", text: "Revenue is up on last quarter." },
        ],
      },
    ],
  ]);
  const dashboards = new Map<string, StoredDashboard>();
  const versions = new Map<
    string,
    {
      revision: number;
      author: "user" | "assistant";
      createdAt: string;
      document: DashboardDocument;
    }[]
  >();
  const store = (
    id: string,
    document: DashboardDocument,
    revision: number,
    extra: Partial<StoredDashboard> = {},
    author: "user" | "assistant" = "user",
  ) => {
    versions.set(id, [
      { revision, author, createdAt: new Date().toISOString(), document },
      ...(versions.get(id) ?? []),
    ]);
    const dashboard: StoredDashboard = {
      id,
      title: document.title,
      document,
      revision,
      updatedAt: new Date().toISOString(),
      access: "owner",
      sharedAt: dashboards.get(id)?.sharedAt ?? null,
      // Pretends a publish removed damageRate, to show a broken tile.
      brokenTiles: document.tiles
        .filter((tile) => tile.query.measures?.includes("damageRate"))
        .map((tile) => ({
          tileId: tile.id,
          reason: "fields-missing" as const,
          missing: ["damageRate"],
        })),
      brokenFilters: [],
      ...extra,
    };
    dashboards.set(id, dashboard);
    return dashboard;
  };
  store(
    "sample-dashboard",
    { ...SAMPLE_ANALYSIS, tiles: SAMPLE_ANALYSIS.tiles.slice(0, 2) },
    1,
    {},
    "assistant",
  );
  store("sample-dashboard", SAMPLE_ANALYSIS, 2);
  store(
    "shared-dashboard",
    { ...SAMPLE_ANALYSIS, title: "Team weekly review", tiles: SAMPLE_ANALYSIS.tiles.slice(0, 3) },
    2,
    { access: "viewer", sharedAt: new Date().toISOString() },
  );
  return { threads, dashboards, versions, store, messages: { used: 0 } };
}

export function mockClient({
  allowExport = true,
  getToken,
  data = previewData(),
}: {
  allowExport?: boolean;
  /** Asked before every request, as the real client would (e.g. over the iframe bridge). */
  getToken?: () => Promise<unknown>;
  /** Shared by clients that should show the same chats and dashboards. */
  data?: PreviewData;
} = {}): EmbedClient {
  const { threads, dashboards, versions, store, messages } = data;
  // Today's messages against a small limit, so the limit notices can be seen.
  const DAILY_LIMIT = 8;
  const usage = () => {
    const now = new Date();
    return {
      used: messages.used,
      limit: DAILY_LIMIT,
      remaining: Math.max(0, DAILY_LIMIT - messages.used),
      resetsAt: new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1),
      ).toISOString(),
      tenantExhausted: false,
    };
  };

  /**
   * Runs a tile as the server would: the saved tile (or the draft
   * sent) through the viewer's view and the page's filters, one page of a table.
   */
  const runTile = async (
    tile: DashboardTile | undefined,
    body: Parameters<EmbedClient["runDashboardTile"]>[2],
    signal?: AbortSignal,
  ): Promise<TileResult> => {
    await getToken?.();
    await sleep(350, signal);
    if (!tile) throw new EmbedRequestError(404, "HQ_CLOUD_DASHBOARD_NOT_FOUND", "Not found.");
    const { query } = tileQuery(
      tile,
      { filters: body.view?.filters ?? [], dateRange: body.view?.dateRange ?? null },
      SHIPMENT_FILTERS,
      new Date(),
    );
    const rows = rowsFor({
      ...query,
      filters: [...(query.filters ?? []), ...(body.pageFilters ?? [])],
    } as DatasetQuery);
    if (!body.page) return { rows, notes: [] };
    const { offset, limit } = body.page;
    return {
      rows: rows.slice(offset, offset + limit),
      page: { offset, limit, hasMore: rows.length > offset + limit },
      notes: [],
    };
  };

  const client: ClientSurface = {
    // The preview's visitor never changes.
    identityVersion: 0,
    onIdentityChange: () => () => {},
    request: async (path) => {
      throw new Error(`The preview has no server to send ${path} to.`);
    },
    // Aborting the message's signal has already ended the reply here.
    stopTurn: async () => false,
    // A reply lives in the page that asked for it, so there is never one to rejoin.
    resumeTurn: async () => null,
    reportAnswer: async () => {},
    getUsage: async () => usage(),
    getCatalog: async () => {
      await getToken?.();
      await sleep(150);
      return catalog(allowExport);
    },
    listThreads: async () => (await client.threadList()).threads,
    threadList: async () => ({
      threads: [...threads.values()]
        .sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt))
        .map(({ id, title, lastActivityAt }) => ({ id, title, lastActivityAt })),
      retentionDays: 90,
    }),
    createThread: async () => {
      const id = crypto.randomUUID();
      const thread = { id, title: "New chat", lastActivityAt: new Date().toISOString(), items: [] };
      threads.set(id, thread);
      return { id, title: thread.title, lastActivityAt: thread.lastActivityAt };
    },
    getThread: async (id: string) => {
      await sleep(200);
      const thread = threads.get(id);
      return { id, title: thread?.title ?? "Chat", items: thread?.items ?? [] };
    },
    deleteThread: async (id: string) => {
      threads.delete(id);
    },
    async *sendMessage(
      threadId: string,
      text: string,
      signal?: AbortSignal,
      context: { dashboardId?: string | null } = {},
    ) {
      const dashboardId = context.dashboardId;
      if (messages.used >= DAILY_LIMIT)
        throw new EmbedRequestError(
          429,
          "HQ_CLOUD_EMBED_USAGE_LIMIT",
          "You've reached today's message limit.",
          {
            limit: "user-messages",
            retryAfterSeconds: Math.max(
              1,
              Math.ceil((new Date(usage().resetsAt).getTime() - Date.now()) / 1_000),
            ),
          },
        );
      messages.used += 1;
      const thread = threads.get(threadId);
      if (thread) {
        if (thread.title === "New chat") thread.title = text.slice(0, 60);
        thread.lastActivityAt = new Date().toISOString();
        thread.items.push({ kind: "user", text });
      }
      let said = "";
      try {
        await sleep(700, signal);
        for (const event of reply(text)) {
          if (event.type === "text") said += event.delta;
          if (event.type === "answer" && thread) thread.items.push(stored(event));
          yield event;
          await sleep(event.type === "text" ? 45 : 500, signal);
          // "Add it", "save", "dashboard": the assistant adds the answer to the
          // open dashboard, or builds a new one.
          if (event.type === "answer" && /add|save|pin|dashboard|analysis/i.test(text)) {
            const tile: DashboardTile = { id: `tile-${Date.now()}`, ...tileFromAnswer(event) };
            const open = dashboardId ? dashboards.get(dashboardId) : undefined;
            const editable = open?.access === "owner" ? open : undefined;
            const saved = editable
              ? store(
                  editable.id,
                  { ...editable.document, tiles: [...editable.document.tiles, tile] },
                  editable.revision + 1,
                  {},
                  "assistant",
                )
              : store(
                  crypto.randomUUID(),
                  { version: 1, title: event.title, tiles: [tile], filters: [] },
                  1,
                  {},
                  "assistant",
                );
            const change = {
              action: editable ? ("updated" as const) : ("created" as const),
              dashboardId: saved.id,
              title: saved.title,
            };
            thread?.items.push({ kind: "dashboard", ...change });
            yield { type: "dashboard", revision: saved.revision, ...change } satisfies TurnEvent;
          }
        }
      } finally {
        // A stopped reply keeps what it said so far.
        if (said) thread?.items.push({ kind: "assistant", text: said });
      }
    },
    runQuery: async (_dataset: string, query: DatasetQuery, signal?: AbortSignal) => {
      await getToken?.();
      await sleep(350, signal);
      return rowsFor(query);
    },
    runDashboardTile: (dashboardId, tileId, body, signal) =>
      runTile(
        dashboards.get(dashboardId)?.document.tiles.find((tile) => tile.id === tileId),
        body,
        signal,
      ),
    runDraftTile: (tile, body, signal) => runTile(tile, body, signal),
    listDashboards: async (scope: "mine" | "shared" = "mine") =>
      [...dashboards.values()]
        .filter((analysis) =>
          scope === "mine" ? analysis.access === "owner" : Boolean(analysis.sharedAt),
        )
        .map((analysis) => ({
          id: analysis.id,
          title: analysis.title,
          revision: analysis.revision,
          tileCount: analysis.document.tiles.length,
          updatedAt: analysis.updatedAt,
          mine: analysis.access === "owner",
        })),
    getDashboard: async (id: string) => {
      await sleep(250);
      const found = dashboards.get(id);
      if (!found) throw new EmbedRequestError(404, "HQ_CLOUD_DASHBOARD_NOT_FOUND", "Not found.");
      return found;
    },
    createDashboard: async (document: DashboardDocument) => store(crypto.randomUUID(), document, 1),
    saveDashboard: async (id: string, document: DashboardDocument, expectedRevision: number) => {
      await sleep(200);
      if (dashboards.get(id)?.revision !== expectedRevision)
        throw new EmbedRequestError(
          409,
          "HQ_CLOUD_DASHBOARD_STALE",
          "This dashboard changed since you opened it. Reload it and apply your change again.",
        );
      return store(id, document, expectedRevision + 1);
    },
    deleteDashboard: async (id: string) => {
      dashboards.delete(id);
    },
    shareDashboard: async (id: string, shared: boolean) => {
      const found = dashboards.get(id)!;
      dashboards.set(id, { ...found, sharedAt: shared ? new Date().toISOString() : null });
      return shared;
    },
    duplicateDashboard: async (id: string) => {
      const found = dashboards.get(id)!;
      return store(
        crypto.randomUUID(),
        { ...found.document, title: `${found.document.title} (copy)` },
        1,
      );
    },
    listDashboardVersions: async (id: string) =>
      (versions.get(id) ?? []).map(({ revision, author, createdAt }) => ({
        revision,
        author,
        createdAt,
      })),
    getDashboardVersion: async (id: string, revision: number) => {
      const found = versions.get(id)?.find((version) => version.revision === revision);
      if (!found) throw new EmbedRequestError(404, "HQ_CLOUD_DASHBOARD_NOT_FOUND", "Not found.");
      return found;
    },
  };
  return client as EmbedClient;
}
