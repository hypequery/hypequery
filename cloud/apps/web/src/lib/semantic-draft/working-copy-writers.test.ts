import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import type { ProtocolDeploymentContract } from "@hypequery/protocol";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import type { ColumnSemantics } from "@hypequery/onboard-engine/column-semantics";

/*
 * Every working-copy compare-and-swap writer, rendered to its SET list and
 * WHERE conjuncts (order-free, parameters inlined). The snapshot was recorded
 * from the hand-written statements before they shared one writer: which
 * columns each write sets, whether it bumps the revision, and which of
 * contract/schema/setup answers it guards must not move. Two deliberate
 * differences from the recording: saveJoinCandidates without a new contract
 * no longer re-sets contract_json to the stored value its guard requires (a
 * no-op), and saveDraftEvidence compares setup answers with the COALESCE form
 * the other writers use (`IS NOT DISTINCT FROM 'null'::jsonb` never matched a
 * SQL NULL column).
 */

const captured = vi.hoisted(() => ({ queries: [] as unknown[], draft: null as unknown }));
vi.mock("@/db", () => ({
  db: {
    execute: async (query: unknown) => {
      captured.queries.push(query);
      return { rows: [{ project_id: "p1" }] };
    },
  },
}));
vi.mock("./draft/draft-record", async (original) => ({
  ...(await original<typeof import("./draft/draft-record")>()),
  readDraft: async () => captured.draft,
}));
vi.mock("@/lib/config/server-environment", () => ({ serverEnvironment: () => ({}) }));
vi.mock("@/lib/control-plane/access", () => ({}));
vi.mock("@/lib/clickhouse/connection-store", () => ({
  getStoredClickHouseConnection: async () => ({ host: "h" }),
}));
vi.mock("@hypequery/onboard-engine/introspection", async (original) => ({
  ...(await original<object>()),
  discoverSchema: async () => rescanned,
}));

import { measureCheckFingerprint } from "@hypequery/onboard-engine/measure-checks";
import * as evidence from "./draft/draft-evidence-store";
import { rescanSchema, saveBusinessProfile, saveDraftContract } from "./draft/store";
import { commitRunCell } from "@/lib/semantic-draft/runs/store";
import { historyConnectionFingerprint } from "@/lib/clickhouse/query-history-store";
import { saveQueryHistory } from "@/lib/semantic-draft/evidence/query-history";
import { historySchemaFingerprint } from "@hypequery/onboard-engine/query-history";
import type { SemanticDraft } from "./draft/draft-record";
import { EMPTY_CONTRACT, applyTool } from "./tools/tools";
import type { ProvisionedDeploymentTarget } from "@/lib/projects/provisioning";

const column = (name: string, type: string) => ({ name, type, comment: "", supported: true });
const schema: DiscoveredSchema = {
  database: "shop",
  truncated: false,
  tables: [
    {
      name: "orders",
      comment: "",
      supported: true,
      engine: "MergeTree",
      columns: [column("id", "UInt64"), column("amount", "Float64"), column("status", "String")],
    },
  ],
};
const rescanned: DiscoveredSchema = { ...schema, database: "shop2" };
const contract = applyTool(
  "upsert_dataset",
  {
    name: "orders",
    table: "orders",
    label: "Orders",
    description: "Every order.",
    dimensions: [
      {
        name: "status",
        column: "status",
        label: "Status",
        description: "State.",
        filterable: true,
        groupable: true,
      },
    ],
    measures: [
      {
        name: "revenue",
        label: "Revenue",
        description: "Total.",
        aggregation: "sum",
        column: "amount",
      },
    ],
    filters: [],
  },
  EMPTY_CONTRACT,
  schema,
).contract;
const stored = { ...contract, legacy: true } as unknown as ProtocolDeploymentContract;
const draft: SemanticDraft = {
  projectId: "p1",
  name: "Draft",
  contract,
  storedContract: stored,
  schema,
  businessProfile: { summary: "Shop" } as SemanticDraft["businessProfile"],
  setupAnswers: null,
  onboardingResolutions: [],
  archived: false,
  deploymentDraftId: "d1",
  createdByUserId: "u0",
  revision: 4,
  updatedAt: new Date("2026-11-01T00:00:00Z"),
};
const withAnswers: SemanticDraft = {
  ...draft,
  setupAnswers: { anchor: { question: "q" } } as unknown as SemanticDraft["setupAnswers"],
};

const dialect = new PgDialect();
const literal = (value: unknown) => {
  const text = JSON.stringify(value) ?? "undefined";
  return text.length > 60
    ? `<${createHash("sha256").update(text).digest("hex").slice(0, 12)}>`
    : text;
};
/** Splits on a top-level separator, outside parentheses. */
function topLevel(text: string, separator: RegExp): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (char === "(") depth++;
    else if (char === ")") depth--;
    else if (depth === 0) {
      const match = separator.exec(text.slice(index));
      if (match?.index === 0) {
        parts.push(text.slice(start, index));
        index += match[0].length - 1;
        start = index + 1;
      }
    }
  }
  parts.push(text.slice(start));
  return parts.map((part) => part.trim()).filter(Boolean);
}
const wrapped = (text: string) =>
  text.startsWith("(") && text.endsWith(")") && topLevel(text, /^\)\(/).length === 1
    ? (() => {
        let depth = 0;
        for (let index = 0; index < text.length - 1; index++) {
          if (text[index] === "(") depth++;
          else if (text[index] === ")") depth--;
          if (depth === 0) return false;
        }
        return true;
      })()
    : false;
function conjuncts(text: string): string[] {
  return topLevel(text, /^ and /i).flatMap((part) =>
    wrapped(part) ? conjuncts(part.slice(1, -1)) : [part],
  );
}
/** The first `keyword` at parenthesis depth 0 from `from`. */
function topIndex(text: string, keyword: string, from: number) {
  let depth = 0;
  for (let index = from; index < text.length; index++) {
    if (text[index] === "(") depth++;
    else if (text[index] === ")") depth--;
    else if (depth === 0 && text.startsWith(keyword, index)) return index;
  }
  return -1;
}
/** The statement as {set, where, rest}: SET items and WHERE conjuncts sorted, whitespace folded. */
function shape(query: unknown) {
  const { sql: raw, params } = dialect.sqlToQuery(query as SQL);
  const text = raw
    .replace(/\s+/g, " ")
    .replace(/\s*([=,+])\s*/g, "$1")
    .replace(/\(\s+/g, "(")
    .replace(/\s+\)/g, ")")
    .replace(/(\w)\s+\(/g, "$1(")
    .replace(/\)(\w)/g, ") $1")
    .trim();
  const inline = (part: string) =>
    part.replace(/\$(\d+)/g, (_, index: string) => literal(params[Number(index) - 1]));
  const head = "UPDATE semantic_draft SET ";
  const start = text.indexOf(head);
  const where = topIndex(text, " WHERE", start);
  const returning = topIndex(text, " RETURNING ", where);
  return {
    set: topLevel(text.slice(start + head.length, where), /^,/)
      .map(inline)
      .sort(),
    where: conjuncts(text.slice(where + " WHERE".length, returning).trim())
      .map(inline)
      .sort(),
    rest: inline(`${text.slice(0, start)}…${text.slice(returning)}`),
  };
}
async function render(run: () => Promise<unknown>, current: SemanticDraft = draft) {
  captured.queries = [];
  captured.draft = current;
  await run();
  expect(captured.queries).toHaveLength(1);
  return shape(captured.queries[0]);
}

beforeAll(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-18T00:00:00Z"));
});
afterAll(() => vi.useRealTimers());

describe("working-copy writers", () => {
  it("keep each writer's SET list, revision bump and guards", async () => {
    const fingerprint = measureCheckFingerprint(draft.contract, draft.schema);
    const evidenceSchema: DiscoveredSchema = {
      ...schema,
      tables: [{ ...schema.tables[0]!, comment: "Checked." }],
    };
    const report = {
      fingerprint,
      sourceFingerprint: "s",
      unitBindings: [],
      checkedAt: "2026-11-18T00:00:00Z",
      tables: ["orders"],
      roles: [],
      observations: [],
      additivity: [],
    } as unknown as ColumnSemantics;
    const connection = {
      host: "h",
      database: "shop",
      username: "u",
      verifiedAt: new Date("2026-11-01T00:00:00Z"),
    } as never;
    const previous = { id: "r1", status: "running", actorId: "u9", consentRevision: 0 } as never;
    const next = { id: "r1", status: "running", actorId: "u9", consentRevision: 1 } as never;
    const target = { project: { id: "p1" }, target: {} } as unknown as ProvisionedDeploymentTarget;
    const writers: Record<string, () => Promise<unknown>> = {
      saveOnboardingAnswers: () =>
        render(() =>
          evidence.saveOnboardingAnswers("p1", "d1", 4, "u1", contract, [
            {
              issueId: "i1",
              table: "orders",
              answer: "yes",
            } as never,
          ]),
        ),
      saveSetupAnswers: () =>
        render(() =>
          evidence.saveSetupAnswers("p1", "d1", 4, "u1", {
            anchor: { question: "other" },
          } as never),
        ),
      saveSetupAnswersFromAnswers: () =>
        render(
          () =>
            evidence.saveSetupAnswers("p1", "d1", 4, "u1", {
              anchor: { question: "q" },
              other: 1,
            } as never),
          withAnswers,
        ),
      saveMeasureChecks: () =>
        render(() =>
          evidence.saveMeasureChecks(draft, [{ fingerprint, dataset: "orders" } as never]),
        ),
      saveMeasureConfirmations: () =>
        render(() =>
          evidence.saveMeasureConfirmations(draft, [
            {
              dataset: "orders",
              measure: "revenue",
              checks: [],
              fingerprint: "f",
              userId: "u1",
              at: "2026-11-18T00:00:00Z",
            },
          ]),
        ),
      saveGrainCheckSchema: () =>
        render(() =>
          evidence.saveGrainCheckSchema("p1", "d1", 4, "u1", evidenceSchema, {
            ...schema,
            truncated: true,
          }),
        ),
      saveColumnSemantics: () => render(() => evidence.saveColumnSemantics(draft, report, "u1")),
      saveJoinCandidates: () =>
        render(() => evidence.saveJoinCandidates(draft, evidenceSchema, "u1")),
      saveJoinCandidatesWithContract: () =>
        render(() => evidence.saveJoinCandidates(draft, evidenceSchema, "u1", contract)),
      saveDraftEvidence: () =>
        render(() => evidence.saveDraftEvidence(withAnswers, evidenceSchema, "u1"), withAnswers),
      saveDraftContract: () => render(() => saveDraftContract("p1", contract, "u1", "d1", 4)),
      saveDraftContractUnversioned: () =>
        render(() => saveDraftContract("p1", contract, "u1", "d1")),
      saveBusinessProfile: () =>
        render(() => saveBusinessProfile("p1", { summary: "New" } as never, "u1", "d1", 4)),
      rescanSchema: () => render(() => rescanSchema(target, "u1", "d1")),
      commitRunCell: () =>
        render(() => commitRunCell(withAnswers, connection, previous, next, evidenceSchema)),
      saveQueryHistory: () =>
        render(() =>
          saveQueryHistory(
            draft,
            {
              schemaFingerprint: historySchemaFingerprint(draft.schema),
              connectionFingerprint: historyConnectionFingerprint(connection),
              consentRevision: 2,
            } as never,
            connection,
            "u1",
          ),
        ),
    };
    const shapes: Record<string, unknown> = {};
    for (const [name, write] of Object.entries(writers)) shapes[name] = await write();
    await expect(`${JSON.stringify(shapes, null, 2)}\n`).toMatchFileSnapshot(
      "./__fixtures__/working-copy-writers.sql.json",
    );
  });
});
