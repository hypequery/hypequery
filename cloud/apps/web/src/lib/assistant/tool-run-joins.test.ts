import { describe, expect, it, vi } from "vitest";
import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";

// The draft store is in memory here: only check_join and upsert_relationship are exercised.
const store = vi.hoisted(() => ({
  draft: null as null | { contract: unknown; revision: number; businessProfile: object },
  saved: [] as unknown[],
}));
vi.mock("@/lib/config/server-environment", () => ({ serverEnvironment: () => ({}) }));
vi.mock("@/lib/control-plane/access", () => ({}));
vi.mock("@/lib/semantic-draft/evidence/ledger-store", () => ({ readDraftLedger: async () => [] }));
vi.mock("@/lib/semantic-draft/draft/store", () => ({
  readDraft: async () => store.draft,
  saveDraftContract: async (_env: string, contract: unknown) => {
    store.saved.push(contract);
    store.draft = { ...store.draft!, contract, revision: store.draft!.revision + 1 };
  },
  saveBusinessProfile: async () => {},
}));

import { EMPTY_CONTRACT, applyTool } from "@/lib/semantic-draft/tools/tools";
import type { Stage } from "./tool-run";
import { runTool } from "./tools";
import type { ChatMode } from "./chat-types";

const column = (name: string, type: string) => ({ name, type, comment: "", supported: true });
const schema: DiscoveredSchema = {
  database: "hq_feedback",
  truncated: false,
  tables: [
    {
      name: "responses",
      comment: "",
      supported: true,
      engine: "MergeTree",
      columns: [column("score", "UInt8"), column("booking_ref", "Nullable(FixedString(6))")],
    },
    {
      name: "bookings",
      comment: "",
      supported: true,
      engine: "MergeTree",
      columns: [column("booking_ref", "FixedString(6)"), column("cabin", "String")],
    },
  ],
};
const copy = (name: string) => ({ label: name, description: `The ${name}.` });
function contract(): ProtocolDeploymentContractAnyVersion {
  const dataset = (name: string, columns: string[]) => ({
    name,
    table: name,
    description: `Every ${name}.`,
    dimensions: columns.map((item) => ({
      name: item,
      column: item,
      ...copy(item),
      filterable: true,
      groupable: true,
    })),
    measures: [],
    filters: [],
  });
  let next = applyTool(
    "upsert_dataset",
    dataset("responses", ["booking_ref"]),
    EMPTY_CONTRACT,
    schema,
  ).contract;
  next = applyTool(
    "upsert_dataset",
    dataset("bookings", ["booking_ref", "cabin"]),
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
const join = {
  dataset: "responses",
  name: "booking",
  kind: "belongsTo",
  target: "bookings",
  from: "booking_ref",
  to: "booking_ref",
  queryable: true,
};
// The booking_ref case: 216,509 refs over 218,006 rows, 325 sampled responses fan out.
const row = {
  child_rows: "10000",
  child_keys: "9990",
  matched_keys: "9990",
  matched_rows: "10000",
  fanout_rows: "325",
  parent_rows: "218006",
  parent_keys: "216509",
  repeated_keys: "1497",
};

describe("check_join gates upsert_relationship within a turn", () => {
  it("needs evidence, returns a repeated key to the model, and adds it once the user confirms", async () => {
    store.draft = { contract: contract(), revision: 1, businessProfile: {} };
    const query = vi.fn<(sql: string, timeoutMs: number) => Promise<string>>(async () =>
      JSON.stringify(row),
    );
    const context = { projectId: "env", userId: "user", joinQuery: async () => query };
    const stage: Stage = { contract: null };
    const call = (name: string, input: unknown) =>
      runTool({ id: name, name, input }, mode, context, stage);

    const unchecked = await call("upsert_relationship", join);
    expect(unchecked.isError).toBe(true);
    expect(unchecked.content).toContain("call check_join for responses.booking_ref");

    const checked = await call("check_join", {
      dataset: "responses",
      from: "booking_ref",
      target: "bookings",
      to: "booking_ref",
    });
    expect(checked.isError).toBe(false);
    const evidence = JSON.parse(checked.content) as Record<string, unknown>;
    expect(evidence).toMatchObject({
      join: "responses.booking_ref → bookings.booking_ref",
      parentKeyUnique: false,
      repeatedParentKeys: 1497,
      sampledRowsCountedMoreThanOnce: 325,
    });
    expect(String(evidence.evidence)).toContain(
      "1,497 booking_ref values repeat in bookings (99.3% unique)",
    );
    expect(query.mock.calls[0]![0]).toContain("countIf(pn > 1) AS repeated_keys");

    const refused = await call("upsert_relationship", join);
    expect(refused.isError).toBe(true);
    expect(refused.content).toContain("ask the user with ask_user");
    expect(store.saved).toHaveLength(0);

    const confirmed = await call("upsert_relationship", { ...join, user_confirmed: true });
    expect(confirmed.isError).toBe(false);
    expect(store.saved).toHaveLength(1);
  });
});
