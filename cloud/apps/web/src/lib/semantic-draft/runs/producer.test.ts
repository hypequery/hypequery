import { expect, it, vi } from "vitest";
const grain = vi.hoisted(() => vi.fn());
vi.mock("@hypequery/onboard-engine/grain-check-runner", () => ({ verifyGrainChecks: grain }));
vi.mock("@hypequery/onboard-engine/query-history", () => ({ inspectQueryHistory: vi.fn() }));
vi.mock("@hypequery/onboard-engine/column-semantics-runner", () => ({
  verifyColumnSemantics: vi.fn(),
}));
vi.mock("@hypequery/onboard-engine/measure-checks", () => ({ verifyMeasures: vi.fn() }));
vi.mock("@hypequery/onboard-engine/join-candidate-runner", () => ({
  verifyJoinCandidates: vi.fn(),
}));
vi.mock("../evidence/history-join-hints", () => ({
  authorizedHistoryJoinHints: vi.fn(),
}));
import { produceCell } from "./producer";
import { withGrainFindings } from "@hypequery/onboard-engine/grain-checks";
import type { SemanticDraft } from "@/lib/semantic-draft/draft/draft-record";
import type { GrainCheckResult } from "@hypequery/onboard-engine/grain-checks";
it("retains untouched grain proofs and their findings across per-table checkpoints", async () => {
  const first = {
    id: "G2",
    table: "first",
    status: "finding",
    summary: "First duplicate evidence",
  } as GrainCheckResult;
  const second = {
    id: "G2",
    table: "second",
    status: "finding",
    summary: "Second duplicate evidence",
  } as GrainCheckResult;
  const schema = withGrainFindings({ database: "analytics", truncated: false, tables: [] }, [
    first,
  ]);
  grain.mockResolvedValue(withGrainFindings(schema, [second]));
  const result = await produceCell(
    {
      id: "grain:second",
      check: "grain",
      table: "second",
      fingerprint: "f",
      status: "pending",
      attempts: 0,
      entryIds: [],
    },
    { schema } as SemanticDraft,
    {} as never,
    {} as never,
    "org",
    ["first", "second"],
  );
  expect(result.schema.grainChecks).toEqual([first, second]);
  expect(result.schema.analysis?.findings.map((f) => f.table)).toEqual(["first", "second"]);
});
