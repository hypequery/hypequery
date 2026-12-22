import { afterEach, describe, expect, it, vi } from "vitest";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";

/**
 * The ClickHouse password never reaches the model, the transcript or a
 * log line, whichever way a check_join probe fails (decision 0014 §5).
 */

const store = vi.hoisted(() => ({
  draft: null as null | { contract: unknown; revision: number; businessProfile: object },
}));
vi.mock("@/lib/config/server-environment", () => ({ serverEnvironment: () => ({}) }));
vi.mock("@/lib/control-plane/access", () => ({}));
vi.mock("@/lib/semantic-draft/evidence/ledger-store", () => ({ readDraftLedger: async () => [] }));
vi.mock("@/lib/billing/ai-credit-store", () => ({ recordAssistantCredit: async () => {} }));
vi.mock("@/lib/semantic-draft/draft/store", () => ({
  readDraft: async () => store.draft,
  saveDraftContract: async () => {},
  saveBusinessProfile: async () => {},
}));

import { withoutCredentials } from "@/lib/privacy/redact-credentials";
import type { JoinQuery } from "@hypequery/onboard-engine/join-candidate-runner";
import { EMPTY_CONTRACT, applyTool } from "@/lib/semantic-draft/tools/tools";
import { runSemanticDraftChat } from "./chat";
import type { ChatMode, RunnerEvent } from "./chat-types";

const chat = (client: never, content: string, joinQuery?: () => Promise<JoinQuery>) =>
  runSemanticDraftChat({
    client,
    messages: [{ role: "user", content }],
    mode,
    projectId: "p",
    organizationId: "o",
    userId: "u",
    ...(joinQuery ? { joinQuery } : {}),
  });

const PASSWORD = "Zq8!uncommon-clickhouse-pass";
const HOST = `https://analytics:${encodeURIComponent(PASSWORD)}@ch.example.com:8443`;

const column = (name: string, type: string) => ({ name, type, comment: "", supported: true });
const schema: DiscoveredSchema = {
  database: "hq",
  truncated: false,
  tables: ["responses", "bookings"].map((name) => ({
    name,
    comment: "",
    supported: true,
    engine: "MergeTree",
    columns: [column("booking_ref", "FixedString(6)")],
  })),
};

function contract() {
  let next = EMPTY_CONTRACT;
  for (const name of ["responses", "bookings"])
    next = applyTool(
      "upsert_dataset",
      {
        name,
        table: name,
        description: `Every ${name}.`,
        dimensions: [
          {
            name: "booking_ref",
            column: "booking_ref",
            label: "Booking",
            description: "The booking.",
            filterable: true,
            groupable: true,
          },
        ],
        measures: [],
        filters: [],
      },
      next,
      schema,
    ).contract;
  return next;
}

const mode = {
  kind: "draft",
  draftId: "d",
  schema,
  approval: "auto",
  base: EMPTY_CONTRACT,
  conversation: "setup",
} as unknown as ChatMode;

const checkJoin = {
  type: "tool_use",
  id: "toolu_join",
  name: "check_join",
  input: { dataset: "responses", from: "booking_ref", target: "bookings", to: "booking_ref" },
};
const usage = { input_tokens: 10, output_tokens: 5 };

function fakeClient() {
  const replies = [
    { id: "msg_1", stop_reason: "tool_use", content: [checkJoin], usage },
    { id: "msg_2", stop_reason: "end_turn", content: [{ type: "text", text: "Noted." }], usage },
  ];
  const requests: unknown[] = [];
  const stream = vi.fn((params: unknown) => {
    requests.push(structuredClone(params));
    const message = replies.shift()!;
    return {
      async *[Symbol.asyncIterator]() {},
      finalMessage: async () => message,
    };
  });
  return { client: { beta: { messages: { stream } } } as never, requests };
}

async function turn(joinQuery: () => Promise<JoinQuery>) {
  store.draft = { contract: contract(), revision: 1, businessProfile: {} };
  const { client, requests } = fakeClient();
  const events: RunnerEvent[] = [];
  for await (const event of chat(client, "Check the booking join.", joinQuery)) events.push(event);
  return { requests, events };
}

const leaks = (value: unknown) => {
  const text = JSON.stringify(value);
  return text.includes(PASSWORD) || text.includes(encodeURIComponent(PASSWORD));
};

afterEach(() => vi.restoreAllMocks());

describe("check_join failures never carry the ClickHouse password", () => {
  it("when the connection can't be opened", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const { requests, events } = await turn(async () => {
      throw new Error(`fetch failed for ${HOST}/?password=${PASSWORD}`);
    });
    // The model is told the check failed, without the credentials.
    const sent = JSON.stringify(requests[1]);
    expect(sent).toContain("The join couldn't be checked");
    expect(sent).toContain("ch.example.com");
    expect(leaks(requests)).toBe(false);
    expect(leaks(events)).toBe(false);
    expect(leaks(errors.mock.calls)).toBe(false);
  });

  it("when ClickHouse echoes the password in a probe's error", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    // As a direct ClickHouse query does: its errors are redacted with the password it used.
    const probe: JoinQuery = async () => {
      throw new Error(`Code: 516. Authentication failed for analytics with ${PASSWORD}`);
    };
    const { requests, events } = await turn(
      async () => (sql, timeoutMs, limits) =>
        withoutCredentials([PASSWORD], () => probe(sql, timeoutMs, limits)),
    );
    expect(JSON.stringify(requests[1])).toContain(
      "Authentication failed for analytics with [redacted]",
    );
    expect(leaks(requests)).toBe(false);
    expect(leaks(events)).toBe(false);
    expect(leaks(errors.mock.calls)).toBe(false);
  });

  it("when a probe throws outright, the evidence the model reads is redacted", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const { events } = await turn(() => {
      // A probe that throws as it is called: check_join keeps the message as
      // the skipped check's reason, which the model reads.
      const error = new Error(`unexpected ${HOST}`);
      return Promise.resolve((() => {
        throw error;
      }) as unknown as JoinQuery);
    });
    expect(leaks(events)).toBe(false);
    expect(leaks(errors.mock.calls)).toBe(false);
  });

  it("when a failure ends the turn, the log line is redacted", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const stream = () => ({
      async *[Symbol.asyncIterator]() {
        throw new Error(`socket hang up ${HOST} password=${PASSWORD}`);
      },
      finalMessage: async () => ({}),
    });
    const events: RunnerEvent[] = [];
    for await (const event of chat({ beta: { messages: { stream } } } as never, "Hi"))
      events.push(event);
    expect(events.find((event) => event.type === "error")).toBeDefined();
    expect(errors).toHaveBeenCalledWith(
      "Semantic draft chat failed.",
      expect.objectContaining({ name: "Error" }),
    );
    expect(leaks(errors.mock.calls)).toBe(false);
  });
});
