import { describe, expect, it, vi } from "vitest";
import { PLAN_CATALOG } from "@/lib/billing/plan-catalog";
import { planLimitRefusal, type PlanLimitRefusal } from "@/lib/billing/plan-limits";
import { threadAccessKey } from "./thread-access";
import { projectProtocolTarget } from "@/lib/projects/protocol-target";

vi.mock("./catalog", () => ({
  embedChatCatalog: vi.fn(() => ({
    datasets: [
      { name: "shipments", filters: [{ name: "region", type: "string", operators: ["eq", "in"] }] },
    ],
  })),
  datasetEndpointPath: vi.fn((_d: unknown, dataset: string) =>
    dataset === "shipments" ? "/api/shipments" : null,
  ),
}));

import { handleThreadsRequest } from "./handler";
import { usageSubjectHash } from "@/lib/usage-metering/subject";

const TARGET = projectProtocolTarget("acme-analytics");
const ID = "7d0c2c1e-3b8a-4f6e-9a51-2c4d6e8f0a1b";
const OWNER = { projectId: "proj-1", tenantKey: "northwind", subject: "user-17" };
/** Thread calls also carry the access the token gives. */
const THREADS = { ...OWNER, accessKey: threadAccessKey("ps-1", []) };

function setup(overrides: Record<string, unknown> = {}) {
  const store = {
    listThreads: vi.fn(async () => []),
    threadRetentionDays: vi.fn(async () => 30),
    createThread: vi.fn(async (_o, title: string) => ({ id: ID, title })),
    readThread: vi.fn(async () => ({ id: ID, title: "t", messageCount: 2, messages: [] })),
    deleteThread: vi.fn(async () => true),
    MAX_THREAD_MESSAGES: 400,
    MAX_THREADS_PER_OWNER: 500,
    countLiveThreads: vi.fn(async () => 0),
    claimTurn: vi.fn(async () => 2),
    releaseTurn: vi.fn(async () => undefined),
    holdsClaim: vi.fn(async () => true),
    stopTurn: vi.fn(async () => true),
    readChatUsage: vi.fn(async () => ({
      organizationId: "org-1",
      tenantTokens: 0,
      organizationTokens: 0,
    })),
    reserveMessage: vi.fn(async () => null as string | null),
    addChatTokens: vi.fn(async () => ({ tenantTokens: 10, organizationTokens: 10 })),
    appendTurn: vi.fn(async () => true),
  };
  const stream = vi.fn(() => ({
    async *[Symbol.asyncIterator]() {
      yield { type: "content_block_delta", delta: { type: "text_delta", text: "Hello" } };
    },
    finalMessage: async () => ({
      stop_reason: "end_turn",
      content: [{ type: "text", text: "Hello" }],
      usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 1_000 },
    }),
  }));
  const write = vi.fn(async (input: unknown) => {
    void input;
  });
  const metered: Array<{ subject: unknown; response: unknown }> = [];
  // The turn record, in memory.
  const recorded = {
    records: [] as Record<string, unknown>[],
    events: [] as { kind: string; body: Record<string, unknown> }[],
    finished: [] as Record<string, unknown>[],
  };
  const deps = {
    assistantLog: { write },
    turnRecord: {
      // Typed loosely: the rows are only collected.
      sink: {
        insertRecord: async (row: Record<string, unknown>) => void recorded.records.push(row),
        insertEvents: async (
          _id: string,
          rows: { kind: string; body: Record<string, unknown> }[],
        ) => void recorded.events.push(...rows),
        finishRecord: async (_id: string, totals: Record<string, unknown>) =>
          void recorded.finished.push(totals),
      } as never,
    },
    authenticate: vi.fn(async () => ({
      ok: true,
      credential: { credentialId: "cred-1", projectId: "proj-1" },
      principal: { subject: "embed:cred-1:user-17", roles: [], scopes: [] },
      subject: "user-17",
      tenantId: "northwind",
      permissionSet: { id: "ps-1", datasets: { shipments: { dimensions: "*", measures: "*" } } },
      constraints: [],
    })) as never,
    store: store as never,
    // One mock for both stores: threads and usage metering.
    usageStore: store as never,
    readContract: vi.fn(async () => ({ deployment: {} })) as never,
    readPermissionSet: vi.fn(async () => ({
      modelTier: "premium",
      limits: { messagesPerUserPerDay: 3, messagesPerTenantPerDay: 40 },
    })) as never,
    client: { beta: { messages: { stream } } } as never,
    runQuery: vi.fn(async () => Response.json({ data: [] })),
    // No notes unless a test sets some, and never a database read.
    readCustomerContext: vi.fn(async () => ({ allCustomers: null, customer: null })),
    analysesStore: {
      readAnalysis: vi.fn(async () => ({ id: ID, title: "Overview", document: {}, revision: 1 })),
    } as never,
    meter: vi.fn((subject: unknown) => async (response: unknown) => {
      metered.push({ subject, response });
    }),
    // The plan has AI credit left unless a test says otherwise.
    checkAiCredit: vi.fn(async () => null as PlanLimitRefusal | null),
    ...overrides,
  };
  const call = (method: string, path: string[] = [], body?: unknown) =>
    handleThreadsRequest(
      new Request("https://acme.hypequery.app/embed/threads", {
        method,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      TARGET,
      path,
      deps,
    );
  return { call, store, stream, deps, write, metered, recorded };
}

const DATA_REQUEST_ID = "0b6f1c9e-1d2a-4c3b-8e4f-5a6b7c8d9e0f";

async function events(response: Response) {
  return (await response.text())
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
}

describe("threads API", () => {
  it("lists, creates, reads and deletes the end user's own threads", async () => {
    const { call, store } = setup();
    expect((await call("GET")).status).toBe(200);
    expect(store.listThreads).toHaveBeenCalledWith(THREADS, expect.any(Date));
    expect((await call("POST", [], {})).status).toBe(201);
    expect(store.createThread).toHaveBeenCalledWith(THREADS, "New chat");
    expect((await call("GET", [ID])).status).toBe(200);
    expect((await call("DELETE", [ID])).status).toBe(200);
    expect((await call("GET", ["nope"])).status).toBe(404);
  });

  it("streams the assistant's turn and stores it against the count it read", async () => {
    const { call, store, stream } = setup();
    const response = await call("POST", [ID, "messages"], { text: "How are carriers doing?" });
    expect(response.headers.get("content-type")).toBe("application/x-ndjson");
    const out = await events(response);
    expect(out.slice(-2)).toEqual([{ type: "done" }, { type: "end", reason: "done" }]);
    expect(stream).toHaveBeenCalledWith(
      expect.objectContaining({ model: "claude-opus-5-5" }),
      expect.anything(),
    );
    // Stored against the count the claim returned: the end user's message before the model
    // runs, keeping the claim, then the reply, releasing it.
    expect(store.appendTurn).toHaveBeenNthCalledWith(
      1,
      THREADS,
      ID,
      2,
      [expect.objectContaining({ role: "user", fromEndUser: true })],
      { claim: expect.any(Date), release: false },
    );
    expect(store.appendTurn).toHaveBeenNthCalledWith(2, THREADS, ID, 3, expect.any(Array), {
      claim: expect.any(Date),
      release: true,
    });
  });

  it("writes the turn as one JSON line per event, done then end last (wire format)", async () => {
    const turnBody = vi.fn(async (source: ReadableStream<string>) =>
      source.pipeThrough(new TextEncoderStream()),
    );
    const { call, store } = setup({ turnBody });
    const response = await call("POST", [ID, "messages"], { text: "How are carriers doing?" });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.text()).toBe(
      '{"type":"activity","label":"Thinking"}\n' +
        '{"type":"text","delta":"Hello"}\n' +
        '{"type":"done"}\n' +
        '{"type":"end","reason":"done"}\n',
    );
    const claim = (store.claimTurn.mock.calls[0] as unknown as [unknown, unknown, Date])[2];
    expect(turnBody).toHaveBeenCalledWith(expect.any(ReadableStream), `${ID}:${claim.getTime()}`);
  });

  it("logs a turn that fails to store, and ends with its error then end", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { call, store } = setup();
    const failure = new Error("db");
    store.appendTurn.mockRejectedValueOnce(failure);
    const text = await (await call("POST", [ID, "messages"], { text: "q" })).text();
    expect(text).toBe(
      '{"type":"error","message":"The reply couldn\'t be saved. Try again."}\n' +
        '{"type":"end","reason":"error"}\n',
    );
    expect(log).toHaveBeenCalledWith("Embedded chat turn failed.", failure);
    log.mockRestore();
  });

  it("keeps the end user's message when the turn fails before its first tool round", async () => {
    const { call, store, stream } = setup();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    stream.mockImplementationOnce(() => {
      throw new Error("overloaded");
    });
    const out = await events(await call("POST", [ID, "messages"], { text: "q" }));
    expect(out.slice(-2)).toEqual([
      { type: "error", message: "The assistant could not respond. Try again." },
      { type: "end", reason: "error" },
    ]);
    expect(store.appendTurn).toHaveBeenCalledOnce();
    expect(store.appendTurn).toHaveBeenCalledWith(
      THREADS,
      ID,
      2,
      [expect.objectContaining({ role: "user", fromEndUser: true })],
      expect.objectContaining({ release: false }),
    );
    expect(store.releaseTurn).toHaveBeenCalledWith(THREADS, ID, expect.any(Date));
  });

  it("frees the thread when the work before the turn throws", async () => {
    const { call, store, stream } = setup();
    store.readChatUsage.mockRejectedValueOnce(new Error("db"));
    await expect(call("POST", [ID, "messages"], { text: "q" })).rejects.toThrow("db");
    const claim = (store.claimTurn.mock.calls[0] as unknown as [unknown, unknown, Date])[2];
    expect(store.releaseTurn).toHaveBeenCalledWith(THREADS, ID, claim);
    store.reserveMessage.mockRejectedValueOnce(new Error("no row"));
    await expect(call("POST", [ID, "messages"], { text: "q" })).rejects.toThrow("no row");
    expect(store.releaseTurn).toHaveBeenCalledTimes(2);
    expect(stream).not.toHaveBeenCalled();
  });

  it("says a turn stopped meanwhile ended stopped", async () => {
    const { call, store } = setup();
    // Stop released the claim: every write under it is refused.
    store.appendTurn.mockResolvedValue(false);
    const out = await events(await call("POST", [ID, "messages"], { text: "q" }));
    expect(out.at(-1)).toEqual({ type: "end", reason: "stopped" });
    expect(out.some((event: { type: string }) => event.type === "done")).toBe(false);
  });

  it("keeps running when the end user's connection closes, and stores the turn", async () => {
    const { call, store } = setup();
    let stored!: () => void;
    const done = new Promise<void>((resolve) => (stored = resolve));
    store.appendTurn.mockImplementation(async (...args: unknown[]) => {
      if ((args[4] as { release: boolean }).release) stored();
      return true;
    });
    const response = await call("POST", [ID, "messages"], { text: "How are carriers doing?" });
    await response.body!.cancel();
    await done;
    // The end user's message, then the finished turn.
    expect(store.appendTurn).toHaveBeenCalledTimes(2);
  });

  it("stops a running reply on request, and says when a thread has one running", async () => {
    const { call, store } = setup();
    const stop = await call("POST", [ID, "stop"]);
    expect(await stop.json()).toEqual({ stopped: true });
    expect(store.stopTurn).toHaveBeenCalledWith(THREADS, ID, expect.any(Date));
    store.readThread.mockResolvedValueOnce({
      id: ID,
      title: "t",
      messageCount: 1,
      running: true,
      lastActivityAt: new Date(),
      messages: [{ seq: 0, role: "user", content: [{ type: "text", text: "Hi" }] }],
    } as never);
    const read = await call("GET", [ID]);
    expect((await read.json()).thread.running).toBe(true);
  });

  it("rejoins a running reply from its stream, or says there is none to rejoin", async () => {
    const replay = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"type":"text","delta":"Hi"}\n'));
        controller.close();
      },
    });
    const resumeTurn = vi.fn(async () => replay);
    const { call, store } = setup({ resumeTurn });
    const at = new Date(1_700_000_000_000);
    store.readThread.mockResolvedValueOnce({ id: ID, turnStartedAt: at } as never);
    const live = await call("GET", [ID, "stream"]);
    expect(await live.text()).toBe('{"type":"text","delta":"Hi"}\n');
    expect(resumeTurn).toHaveBeenCalledWith(`${ID}:${at.getTime()}`);
    store.readThread.mockResolvedValueOnce({ id: ID, turnStartedAt: null } as never);
    expect((await call("GET", [ID, "stream"])).status).toBe(204);
  });

  it("tells the assistant which analysis is open", async () => {
    const { call, stream } = setup();
    await events(await call("POST", [ID, "messages"], { text: "add churn", dashboardId: ID }));
    const request = (
      stream.mock.calls[0] as unknown as [{ messages: Array<{ content: Array<{ text: string }> }> }]
    )[0];
    expect(
      request.messages
        .at(-1)!
        .content.map((block) => block.text)
        .join(" "),
    ).toContain('"Overview" open');
  });

  it("logs the turn by pseudonym with its tools, tokens and data requests, never what was said", async () => {
    const runQuery = vi.fn(async () =>
      Response.json(
        { data: [{ carrier: "RESULT-CANARY-L06", shipments: 3 }] },
        { headers: { "x-hypequery-request-id": DATA_REQUEST_ID } },
      ),
    );
    const turn = (content: unknown[], stop_reason: string) => ({
      async *[Symbol.asyncIterator]() {},
      finalMessage: async () => ({
        stop_reason,
        content,
        usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 1_000 },
      }),
    });
    const stream = vi
      .fn()
      .mockReturnValueOnce(
        turn(
          [
            {
              type: "tool_use",
              id: "toolu_1",
              name: "run_query",
              input: {
                dataset: "shipments",
                title: "TITLE-CANARY-L06",
                query: { measures: ["shipments"] },
              },
            },
          ],
          "tool_use",
        ),
      )
      .mockReturnValueOnce(turn([{ type: "text", text: "REPLY-CANARY-L06" }], "end_turn"));
    const { call, write } = setup({
      runQuery,
      client: { beta: { messages: { stream } } },
      readContract: vi.fn(async () => ({ deployment: { datasets: [] } })),
      // The provider's customer context notes reach the model, never the log.
      readCustomerContext: vi.fn(async () => ({
        allCustomers: "NOTE-CANARY-L06 all customers",
        customer: "NOTE-CANARY-L06 northwind",
      })),
    });
    const out = await events(
      await call("POST", [ID, "messages"], { text: "PROMPT-CANARY-L06 carriers?" }),
    );
    expect(out.at(-1)).toEqual({ type: "end", reason: "done" });
    expect(write).toHaveBeenCalledTimes(1);
    const entry = write.mock.calls[0]![0];
    expect(entry).toMatchObject({
      projectId: "proj-1",
      surface: "embedded-chat",
      threadId: ID,
      tenantId: "northwind",
      actor: {
        kind: "end-user",
        credentialId: "cred-1",
        subjectHash: usageSubjectHash("proj-1", "northwind", "user-17"),
      },
      model: "claude-opus-5-5",
      modelRequests: 2,
      inputTokens: 200,
      outputTokens: 40,
      cacheReadTokens: 2_000,
      status: 200,
      outcome: "success",
      toolCalls: [{ name: "run_query", outcome: "ok", requestIds: [DATA_REQUEST_ID] }],
    });
    const stored = JSON.stringify(entry);
    for (const canary of [
      "PROMPT-CANARY-L06",
      "REPLY-CANARY-L06",
      "RESULT-CANARY-L06",
      "TITLE-CANARY-L06",
      "NOTE-CANARY-L06",
      "user-17",
    ])
      expect(stored).not.toContain(canary);
  });

  it("records the embedded turn by pseudonym, with its query attempts", async () => {
    const runQuery = vi.fn(async () =>
      Response.json(
        { data: [{ carrier: "DHL", shipments: 3 }] },
        { headers: { "x-hypequery-request-id": DATA_REQUEST_ID } },
      ),
    );
    const turn = (content: unknown[], stop_reason: string) => ({
      async *[Symbol.asyncIterator]() {},
      finalMessage: async () => ({
        stop_reason,
        content,
        usage: { input_tokens: 100, output_tokens: 20 },
      }),
    });
    const stream = vi
      .fn()
      .mockReturnValueOnce(
        turn(
          [
            {
              type: "tool_use",
              id: "toolu_1",
              name: "run_query",
              input: {
                dataset: "shipments",
                title: "By carrier",
                query: { measures: ["shipments"] },
              },
            },
          ],
          "tool_use",
        ),
      )
      .mockReturnValueOnce(turn([{ type: "text", text: "DHL leads with 3." }], "end_turn"));
    const { call, recorded } = setup({
      runQuery,
      client: { beta: { messages: { stream } } },
      readContract: vi.fn(async () => ({
        deployment: { datasets: [] },
        releaseIdentity: "release-9",
        activationRevision: "rev-9",
      })),
    });
    const out = await events(
      await call("POST", [ID, "messages"], { text: "Shipments by carrier?" }),
    );
    expect(out.at(-1)).toEqual({ type: "end", reason: "done" });
    expect(recorded.records).toEqual([
      expect.objectContaining({
        surface: "embed",
        embedThreadId: ID,
        turnIndex: 2,
        tenantId: "northwind",
        actor: {
          kind: "end-user",
          credentialId: "cred-1",
          subjectHash: usageSubjectHash("proj-1", "northwind", "user-17"),
        },
        release: { identity: "release-9", activationRevision: "rev-9" },
      }),
    ]);
    expect(JSON.stringify(recorded.records)).not.toContain("user-17");
    expect(recorded.events.map((event) => event.kind)).toEqual([
      "model.request",
      "query.attempt",
      "interpretation",
      "query.result",
      "answer",
      "tool.call",
      "model.request",
      "claims",
      "turn.end",
    ]);
    expect(recorded.finished).toEqual([expect.objectContaining({ outcome: "answered" })]);
  });

  it("logs refused turns with their code, and a turn that lost a race as failed", async () => {
    const limited = setup();
    limited.store.reserveMessage.mockResolvedValueOnce("tenant-messages");
    expect((await limited.call("POST", [ID, "messages"], { text: "q" })).status).toBe(429);
    expect(limited.write.mock.calls[0]![0]).toMatchObject({
      status: 429,
      outcome: "rejected",
      errorCode: "HQ_CLOUD_EMBED_USAGE_LIMIT:tenant-messages",
      modelRequests: 0,
    });

    const busy = setup();
    busy.store.claimTurn.mockResolvedValueOnce(null as never);
    expect((await busy.call("POST", [ID, "messages"], { text: "q" })).status).toBe(409);
    expect(busy.write.mock.calls[0]![0]).toMatchObject({
      outcome: "rejected",
      errorCode: "HQ_CLOUD_THREAD_BUSY",
    });

    const raced = setup();
    raced.store.appendTurn.mockResolvedValue(false);
    await events(await raced.call("POST", [ID, "messages"], { text: "q" }));
    expect(raced.write).toHaveBeenCalledTimes(1);
    expect(raced.write.mock.calls[0]![0]).toMatchObject({
      outcome: "failed",
      errorCode: "thread-conflict",
    });
  });

  it("logs an AI credit refusal as rejected with the plan's code, which the end user never sees", async () => {
    const { call, write } = setup({
      checkAiCredit: vi.fn(async () =>
        planLimitRefusal("aiCredit", "beta", PLAN_CATALOG.beta, new Date()),
      ),
    });
    expect((await call("POST", [ID, "messages"], { text: "q" })).status).toBe(503);
    expect(write).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0]![0]).toMatchObject({
      status: 503,
      outcome: "rejected",
      errorCode: "HQ_CLOUD_PLAN_AI_CREDIT_EXHAUSTED",
    });
  });

  it("never logs thread listing, reads or unauthenticated calls as assistant turns", async () => {
    const { call, write } = setup();
    await call("GET");
    await call("GET", [ID]);
    expect(write).not.toHaveBeenCalled();
  });

  it("tells the assistant the page's filters, and refuses ones the catalog doesn't declare", async () => {
    const region = (operator: string, name = "region") => ({
      kind: "comparison",
      operator,
      left: { kind: "reference", name },
      right: { kind: "literal", value: "EMEA" },
    });
    const { call, stream, store } = setup();
    await events(await call("POST", [ID, "messages"], { text: "q", pageFilters: [region("eq")] }));
    const request = (
      stream.mock.calls[0] as unknown as [{ messages: Array<{ content: Array<{ text: string }> }> }]
    )[0];
    expect(
      request.messages
        .at(-1)!
        .content.map((block) => block.text)
        .join(" "),
    ).toContain("page the user is on is filtered");

    for (const filter of [region("eq", "cost_center"), region("between")]) {
      const refused = await call("POST", [ID, "messages"], { text: "q", pageFilters: [filter] });
      expect(refused.status).toBe(400);
    }
    // Refused before the turn is claimed or a message reserved.
    expect(store.claimTurn).toHaveBeenCalledTimes(1);
    expect(store.reserveMessage).toHaveBeenCalledTimes(1);
  });

  it("narrows what runs to the page's filters, but keeps the answer's query as asked", async () => {
    const pageFilter = {
      kind: "comparison",
      operator: "eq",
      left: { kind: "reference", name: "region" },
      right: { kind: "literal", value: "EMEA" },
    };
    const { call, stream, deps } = setup({
      readContract: vi.fn(async () => ({ deployment: { datasets: [] } })),
    });
    // The model asks for one query, then replies.
    stream.mockImplementationOnce((() => ({
      async *[Symbol.asyncIterator]() {},
      finalMessage: async () => ({
        stop_reason: "tool_use",
        content: [
          {
            type: "tool_use",
            id: "tool-1",
            name: "run_query",
            input: {
              dataset: "shipments",
              title: "Shipments",
              query: { measures: ["shipments"] },
            },
          },
        ],
        usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 0 },
      }),
    })) as never);
    deps.runQuery.mockImplementation(async () => Response.json({ data: [{ shipments: 4 }] }));
    const out = await events(
      await call("POST", [ID, "messages"], { text: "q", pageFilters: [pageFilter] }),
    );
    expect(deps.runQuery).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      "/api/shipments",
      { measures: ["shipments"], filters: [pageFilter] },
    );
    // Stored without the page's filter, so the card follows whichever page shows it.
    const answer = out.find((event) => event.type === "answer");
    expect(answer.query).toEqual({ measures: ["shipments"] });
  });

  it("redacts a pasted credential before the model or the stored thread sees it", async () => {
    const { call, store, stream } = setup();
    const key = `hqgw_v1_${"k".repeat(43)}`;
    await events(await call("POST", [ID, "messages"], { text: `Why does ${key} fail?` }));
    const request = (
      stream.mock.calls[0] as unknown as [{ messages: Array<{ content: Array<{ text: string }> }> }]
    )[0];
    const sent = JSON.stringify(request.messages);
    const stored = JSON.stringify((store.appendTurn.mock.calls[0] as unknown[])[3]);
    for (const text of [sent, stored]) {
      expect(text).not.toContain(key);
      expect(text).toContain("Why does [redacted hypequery key] fail?");
    }
    await call("POST", [], { title: `password: hunter2` });
    expect(store.createThread).toHaveBeenLastCalledWith(THREADS, "password: [redacted password]");
  });

  it("replays a stored thread to the model without the app's request IDs, and shows them on reload", async () => {
    const stored = [
      { role: "user", content: [{ type: "text", text: "Which carriers?" }] },
      {
        role: "assistant",
        content: [
          {
            type: "tool_use",
            id: "toolu_1",
            name: "run_query",
            input: { dataset: "shipments", title: "Shipments", query: { measures: ["shipments"] } },
          },
        ],
      },
      {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "toolu_1",
            content: "{}",
            hypequery_request_id: "3f1d9c2e-5b4a-4c8d-9e7f-1a2b3c4d5e6f",
          },
        ],
      },
      { role: "assistant", content: [{ type: "text", text: "DHL leads." }] },
    ];
    const { call, store, stream } = setup();
    store.readThread.mockResolvedValue({
      id: ID,
      title: "t",
      messageCount: 4,
      messages: stored as never,
    });
    const reloaded = (await (await call("GET", [ID])).json()) as {
      thread: { items: { kind: string; requestId?: string }[] };
    };
    expect(reloaded.thread.items.find((item) => item.kind === "answer")).toMatchObject({
      requestId: "3f1d9c2e-5b4a-4c8d-9e7f-1a2b3c4d5e6f",
    });
    await events(await call("POST", [ID, "messages"], { text: "And by month?" }));
    const sent = (stream.mock.calls[0] as unknown as [{ messages: unknown[] }])[0].messages;
    expect(sent[2]).toEqual({
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "{}" }],
    });
    expect(JSON.stringify(sent)).not.toContain("hypequery_request_id");
  });

  it("reports a turn that lost a race instead of storing it", async () => {
    const { call, store } = setup();
    store.appendTurn.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const out = await events(await call("POST", [ID, "messages"], { text: "q" }));
    expect(out.slice(-2)).toEqual([
      { type: "error", message: "This conversation changed elsewhere. Reload it and ask again." },
      { type: "end", reason: "error" },
    ]);
  });

  it("reserves the message against the permission set's limits before the model runs", async () => {
    const { call, store, stream } = setup();
    store.reserveMessage.mockResolvedValueOnce("user-messages");
    const response = await call("POST", [ID, "messages"], { text: "q" });
    expect(response.status).toBe(429);
    expect(Number(response.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await response.json()).error).toEqual({
      code: "HQ_CLOUD_EMBED_USAGE_LIMIT",
      message: "You've reached today's message limit. Try again tomorrow.",
      limit: "user-messages",
    });
    expect(store.reserveMessage).toHaveBeenCalledWith(
      OWNER,
      "org-1",
      // Limits the set doesn't name take the defaults.
      { messagesPerUserPerDay: 3, messagesPerTenantPerDay: 40 },
      expect.any(Date),
    );
    expect(stream).not.toHaveBeenCalled();
    // The turn claim is given back.
    expect(store.releaseTurn).toHaveBeenCalledWith(THREADS, ID, expect.any(Date));
  });

  it("refuses at the tenant's daily message limit (messagesPerTenantPerDay)", async () => {
    const { call, store, stream } = setup();
    store.reserveMessage.mockResolvedValueOnce("tenant-messages");
    const response = await call("POST", [ID, "messages"], { text: "q" });
    expect(response.status).toBe(429);
    expect((await response.json()).error).toMatchObject({
      code: "HQ_CLOUD_EMBED_USAGE_LIMIT",
      limit: "tenant-messages",
    });
    expect(stream).not.toHaveBeenCalled();
    expect(store.releaseTurn).toHaveBeenCalledWith(THREADS, ID, expect.any(Date));
  });

  it.each([
    // Customer access sets none: the default allowance.
    [
      "tenant-tokens",
      { tenantTokens: 10_000_000, organizationTokens: 10_000_000, tenantTokensPerMonth: null },
    ],
    // The project's own allowance from Customer access.
    ["tenant-tokens", { tenantTokens: 500, organizationTokens: 500, tenantTokensPerMonth: 500 }],
  ])("refuses at the %s cap before reserving a message", async (limit, totals) => {
    const { call, store, stream } = setup({
      readPermissionSet: vi.fn(async () => ({
        modelTier: "standard",
        limits: { messagesPerUserPerDay: 3, messagesPerTenantPerDay: 40 },
      })),
    });
    store.readChatUsage.mockResolvedValueOnce({ organizationId: "org-1", ...totals });
    const response = await call("POST", [ID, "messages"], { text: "q" });
    expect(response.status).toBe(429);
    expect((await response.json()).error).toMatchObject({
      code: "HQ_CLOUD_EMBED_USAGE_LIMIT",
      limit,
    });
    expect(store.readChatUsage).toHaveBeenCalledWith(
      { projectId: "proj-1", tenantKey: "northwind" },
      expect.any(Date),
    );
    expect(store.reserveMessage).not.toHaveBeenCalled();
    expect(stream).not.toHaveBeenCalled();
    expect(store.releaseTurn).toHaveBeenCalledWith(THREADS, ID, expect.any(Date));
  });

  it("has no organisation token cap: the plan's AI credit is its only allowance", async () => {
    const { call, store, stream } = setup();
    store.readChatUsage.mockResolvedValueOnce({
      organizationId: "org-1",
      tenantTokens: 0,
      organizationTokens: 500_000_000,
      tenantTokensPerMonth: null,
    } as never);
    const out = await events(await call("POST", [ID, "messages"], { text: "q" }));
    expect(out.at(-1)).toEqual({ type: "end", reason: "done" });
    expect(stream).toHaveBeenCalled();
  });

  it("tells the end user only that the assistant is unavailable once AI credit is used up", async () => {
    const refusal = planLimitRefusal("aiCredit", "beta", PLAN_CATALOG.beta, new Date());
    const checkAiCredit = vi.fn(async () => refusal);
    const { call, store, stream } = setup({ checkAiCredit });
    const response = await call("POST", [ID, "messages"], { text: "q" });
    expect(response.status).toBe(503);
    const body = await response.json();
    expect(body).toEqual({
      error: {
        code: "HQ_CLOUD_EMBED_CHAT_UNAVAILABLE",
        message: "The assistant isn't available right now.",
      },
    });
    // Nothing of the provider's plan or billing reaches their customer.
    expect(JSON.stringify(body)).not.toMatch(/credit|plan|upgrade|trial|PLAN/i);
    expect(checkAiCredit).toHaveBeenCalledWith("org-1", expect.any(Date));
    expect(store.reserveMessage).not.toHaveBeenCalled();
    expect(stream).not.toHaveBeenCalled();
    expect(store.releaseTurn).toHaveBeenCalledWith(THREADS, ID, expect.any(Date));
  });

  it("counts every model response's tokens against the tenant and organization", async () => {
    const { call, store } = setup();
    const out = await events(await call("POST", [ID, "messages"], { text: "q" }));
    expect(out.at(-2)).toEqual({ type: "done" });
    expect(store.addChatTokens).toHaveBeenCalledWith(
      { projectId: "proj-1", tenantKey: "northwind" },
      "org-1",
      expect.objectContaining({ input_tokens: 100, output_tokens: 20 }),
      expect.any(Date),
    );
  });

  it("records each response's provider cost as the tenant's AI credit", async () => {
    const { call, metered } = setup();
    await events(await call("POST", [ID, "messages"], { text: "q" }));
    expect(metered).toEqual([
      {
        subject: {
          organizationId: "org-1",
          projectId: "proj-1",
          surface: "embed",
          operation: "reply",
          tenantKey: "northwind",
        },
        response: {
          model: "claude-opus-5-5",
          usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 1_000 },
        },
      },
    ]);
  });

  it("refuses a second turn while one is running, before reserving anything", async () => {
    const { call, store, stream } = setup();
    store.claimTurn.mockResolvedValueOnce(null as never);
    const response = await call("POST", [ID, "messages"], { text: "q" });
    expect(response.status).toBe(409);
    expect(store.reserveMessage).not.toHaveBeenCalled();
    expect(stream).not.toHaveBeenCalled();
  });

  it("ends the stream with an error and releases the claim when storing fails", async () => {
    const { call, store } = setup();
    store.appendTurn.mockRejectedValueOnce(new Error("db"));
    const out = await events(await call("POST", [ID, "messages"], { text: "q" }));
    expect(out.slice(-2)).toEqual([
      { type: "error", message: "The reply couldn't be saved. Try again." },
      { type: "end", reason: "error" },
    ]);
    expect(store.releaseTurn).toHaveBeenCalledWith(THREADS, ID, expect.any(Date));
  });

  it("refuses NUL in messages and titles, and full threads", async () => {
    const { call, store } = setup();
    expect((await call("POST", [ID, "messages"], { text: "a\u0000b" })).status).toBe(400);
    expect((await call("POST", [], { title: "a\u0000b" })).status).toBe(400);
    store.readThread.mockResolvedValueOnce({
      id: ID,
      title: "t",
      messageCount: 400,
      messages: [],
    } as never);
    expect((await call("POST", [ID, "messages"], { text: "q" })).status).toBe(409);
  });

  it("answers from the thread as claimed, when a turn finished since it was read", async () => {
    const { call, store, stream } = setup();
    const earlier = [
      { seq: 0, role: "user", content: [{ type: "text", text: "First question" }] },
      { seq: 1, role: "assistant", content: [{ type: "text", text: "First answer" }] },
    ];
    // Read before another tab's turn was stored, claimed after it.
    store.readThread
      .mockResolvedValueOnce({ id: ID, title: "t", messageCount: 0, messages: [] } as never)
      .mockResolvedValueOnce({
        id: ID,
        title: "t",
        messageCount: 2,
        messages: earlier,
      } as never);

    await events(await call("POST", [ID, "messages"], { text: "And then?" }));

    const [request] = stream.mock.calls[0] as unknown as [{ messages: unknown[] }];
    expect(JSON.stringify(request.messages)).toContain("First answer");
  });

  it("refuses a thread another turn filled since it was read, and frees the claim", async () => {
    const { call, store, stream } = setup();
    const at = (messageCount: number) =>
      ({ id: ID, title: "t", messageCount, messages: [] }) as never;
    store.readThread.mockResolvedValueOnce(at(398)).mockResolvedValueOnce(at(400));
    store.claimTurn.mockResolvedValueOnce(400);

    const response = await call("POST", [ID, "messages"], { text: "q" });

    expect(response.status).toBe(409);
    expect((await response.json()).error.code).toBe("HQ_CLOUD_THREAD_FULL");
    expect(store.releaseTurn).toHaveBeenCalledWith(THREADS, ID, expect.any(Date));
    expect(store.reserveMessage).not.toHaveBeenCalled();
    expect(stream).not.toHaveBeenCalled();
  });

  it("says so when the assistant or a published model isn't available", async () => {
    expect(
      (await setup({ client: null }).call("POST", [ID, "messages"], { text: "q" })).status,
    ).toBe(503);
    expect(
      (
        await setup({ readContract: async () => undefined }).call("POST", [ID, "messages"], {
          text: "q",
        })
      ).status,
    ).toBe(503);
  });

  it("refuses an empty or oversized message and unknown threads", async () => {
    const { call, store } = setup();
    expect((await call("POST", [ID, "messages"], { text: " " })).status).toBe(400);
    expect((await call("POST", [ID, "messages"], { text: "x".repeat(4_001) })).status).toBe(400);
    store.readThread.mockResolvedValueOnce(null as never);
    expect((await call("POST", [ID, "messages"], { text: "q" })).status).toBe(404);
  });

  it("refuses requests without a valid end-user token", async () => {
    const { call } = setup({
      authenticate: async () => ({ ok: false, reason: "unauthenticated" }),
    });
    expect((await call("GET")).status).toBe(401);
  });
});

describe("customer context in the prompt", () => {
  const NOTES: Record<string, string> = {
    northwind: "NORTHWIND-ONLY: fiscal year starts in April.",
    globex: "GLOBEX-ONLY: amounts are in euros.",
  };
  const authenticateAs = (tenantId: string) =>
    vi.fn(async () => ({
      ok: true,
      credential: { credentialId: "cred-1", projectId: "proj-1" },
      principal: { subject: `embed:cred-1:${tenantId}-user`, roles: [], scopes: [] },
      subject: `${tenantId}-user`,
      tenantId,
      permissionSet: { id: "ps-1", datasets: { shipments: { dimensions: "*", measures: "*" } } },
      constraints: [],
    })) as never;
  /** Reads like the store: the project note, plus only the named tenant's note. */
  const readCustomerContext = vi.fn(async (owner: { projectId: string; tenantKey: string }) => ({
    allCustomers: owner.projectId === "proj-1" ? "ALL-CUSTOMERS: amounts exclude tax." : null,
    customer: NOTES[owner.tenantKey] ?? null,
  }));
  const systemOf = (stream: ReturnType<typeof vi.fn>) =>
    (stream.mock.calls[0] as unknown as [{ system: { text: string }[] }])[0].system[0]!.text;

  it("gives a tenant the all-customers note and its own note, never another tenant's", async () => {
    for (const [tenant, other] of [
      ["northwind", "globex"],
      ["globex", "northwind"],
    ] as const) {
      const { call, stream } = setup({
        authenticate: authenticateAs(tenant),
        readCustomerContext,
      });
      const response = await call("POST", [ID, "messages"], { text: "How are carriers doing?" });
      await events(response);
      const system = systemOf(stream as never);
      expect(system).toContain("ALL-CUSTOMERS: amounts exclude tax.");
      expect(system).toContain(NOTES[tenant]!);
      expect(system).not.toContain(NOTES[other]!);
      expect(system.indexOf("All customers:")).toBeLessThan(system.indexOf("This customer:"));
      expect(system.indexOf("</customer_context>")).toBeLessThan(system.indexOf("<catalog>"));
    }
    // The lookup was keyed by the verified token's tenant, one read per turn.
    expect(readCustomerContext).toHaveBeenCalledWith({
      projectId: "proj-1",
      tenantKey: "northwind",
    });
    expect(readCustomerContext).toHaveBeenCalledWith({ projectId: "proj-1", tenantKey: "globex" });
  });

  it("ignores a tenant named in the request body", async () => {
    const { call, stream } = setup({
      authenticate: authenticateAs("northwind"),
      readCustomerContext,
    });
    const response = await call("POST", [ID, "messages"], {
      text: "hi",
      tenantKey: "globex",
    });
    expect(response.status).toBe(400);
    expect(stream).not.toHaveBeenCalled();
  });

  it("adds no block for a project with no notes", async () => {
    const { call, stream } = setup();
    await events(await call("POST", [ID, "messages"], { text: "hello" }));
    expect(systemOf(stream as never)).not.toContain("customer_context");
  });
});
