import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  documentSourceFingerprint,
  makeDocumentProposal,
} from "@/lib/semantic-draft/documents/document-decisions";
import type { SemanticDraft } from "@/lib/semantic-draft/draft/draft-record";
const mocks = vi.hoisted(() => ({
  origin: vi.fn(),
  context: vi.fn(),
  target: vi.fn(),
  draft: vi.fn(),
  ledger: vi.fn(),
  proposals: vi.fn(),
  write: vi.fn(),
}));
vi.mock("@/lib/http/same-origin", () => ({ isSameOriginRequest: mocks.origin }));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: mocks.context,
}));
vi.mock("@/lib/projects/provisioning", () => ({ getDefaultDeploymentTarget: mocks.target }));
vi.mock("@/lib/semantic-draft/draft/store", () => ({
  readDraft: mocks.draft,
  SemanticDraftConflictError: class extends Error {},
  SemanticDraftNotFoundError: class extends Error {},
  SemanticDraftReadOnlyError: class extends Error {},
  SemanticDraftConnectionError: class extends Error {},
}));
vi.mock("@/lib/semantic-draft/evidence/ledger-store", () => ({ readDraftLedger: mocks.ledger }));
vi.mock("@/lib/semantic-draft/documents/document-decision-store", () => ({
  readDocumentProposals: mocks.proposals,
  writeDocumentProposal: mocks.write,
}));
import { GET, POST } from "./route";
const draftId = "11111111-1111-4111-8111-111111111111";
const draft = {
  projectId: "env",
  deploymentDraftId: draftId,
  revision: 4,
  archived: false,
  contract: {
    kind: "hypequery-deployment",
    version: 2,
    datasets: [
      {
        name: "orders",
        source: "orders",
        measures: [{ name: "revenue", aggregation: "sum", field: "amount", filters: [] }],
        dimensions: [],
        filters: [],
        relationships: [],
      },
    ],
  },
  schema: { database: "analytics", tables: [], truncated: false },
} as unknown as SemanticDraft;
const edit = {
  document: "model" as const,
  section: "Revenue",
  change: "override" as const,
  text: "Count invoices instead",
  scope: { tables: [], measures: ["orders.revenue"] },
};
const fact = {
  id: "a".repeat(64),
  kind: "fact" as const,
  claim: "Measured sum",
  evidence: "Compared",
  proof: {
    sql: "SELECT sum(amount) FROM orders",
    result: { total: "42" },
    at: "2026-10-24T10:00:00Z",
  },
  status: "active" as const,
  logicalKey: "M1",
  fingerprint: "measured",
  recordedAt: "2026-10-24T10:00:00Z",
  confidence: "high" as const,
  impact: "No delta",
  appliesTo: { tables: ["orders"], measures: ["orders.revenue"] },
};
const fingerprint = documentSourceFingerprint(draft, [fact]);
const proposal = makeDocumentProposal({
  id: "22222222-2222-4222-8222-222222222222",
  edit,
  draft,
  entries: [fact],
  userId: "member",
  at: "2026-10-24T10:00:00Z",
});
const request = (body?: unknown, selected = draftId) =>
  new Request(
    `https://cloud.example/api/semantic-draft/document-decisions${selected ? `?draft=${selected}` : ""}`,
    {
      method: body ? "POST" : "GET",
      headers: { "content-type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    },
  );
const body = { action: "propose", revision: 4, sourceFingerprint: fingerprint, edit };
beforeEach(() => {
  vi.resetAllMocks();
  mocks.origin.mockReturnValue(true);
  mocks.context.mockResolvedValue({
    organization: { id: "org" },
    session: { user: { id: "member" } },
    membership: { role: "admin" },
  });
  mocks.target.mockResolvedValue({ project: { id: "env" } });
  mocks.draft.mockResolvedValue(draft);
  mocks.ledger.mockResolvedValue([fact]);
  mocks.proposals.mockResolvedValue([proposal]);
});
describe("document decision API", () => {
  it("reads only the selected authorized draft and exposes direct proof for review", async () => {
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect(mocks.draft).toHaveBeenCalledWith("env", draftId);
    expect((await response.json()).proposals[0].contradictions[0].proof.result).toEqual({
      total: "42",
    });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect((await GET(request(undefined, ""))).status).toBe(400);
  });
  it("proposes without creating an accepted decision, and requires proof acknowledgement on apply", async () => {
    const response = await POST(request(body));
    expect(response.status).toBe(200);
    const created = (await response.json()).proposal;
    expect(created.status).toBe("proposed");
    expect(created.entry).toBeUndefined();
    const answer = {
      action: "apply",
      revision: 4,
      sourceFingerprint: fingerprint,
      proposalId: proposal.id,
      acknowledged: [],
    };
    expect((await POST(request(answer))).status).toBe(409);
    const applied = await POST(request({ ...answer, acknowledged: [fact.id] }));
    expect(applied.status).toBe(200);
    const result = await applied.json();
    expect(result.revision).toBe(5);
    expect(result.proposal.entry.confidence).toBe("low");
    expect(result.request).not.toContain("SELECT");
    expect(mocks.write.mock.calls.at(-1)?.[0]).toBe(draft);
    expect(mocks.write.mock.calls.at(-1)?.[2]).toEqual(proposal);
  });
  it("refuses changed working revisions, archives and changed proof at the same revision", async () => {
    expect((await POST(request({ ...body, revision: 3 }))).status).toBe(409);
    mocks.draft.mockResolvedValueOnce({ ...draft, archived: true });
    expect((await POST(request(body))).status).toBe(409);
    mocks.draft.mockResolvedValueOnce({ ...draft, schema: { ...draft.schema, measureChecks: [] } });
    expect((await POST(request(body))).status).toBe(409);
    expect(mocks.write).not.toHaveBeenCalled();
  });
  it("requires same-origin, authentication and authoring role before reading customer evidence", async () => {
    mocks.origin.mockReturnValue(false);
    expect((await POST(request(body))).status).toBe(403);
    mocks.origin.mockReturnValue(true);
    mocks.context.mockResolvedValue(null);
    expect((await GET(request())).status).toBe(401);
    mocks.context.mockResolvedValue({ membership: { role: "analyst" } });
    expect((await POST(request(body))).status).toBe(403);
    expect(mocks.draft).not.toHaveBeenCalled();
  });
  it("does not accept proposals or facts from another scope or caller-supplied truth", async () => {
    mocks.draft.mockResolvedValueOnce(null);
    expect((await POST(request(body))).status).toBe(404);
    mocks.proposals.mockResolvedValueOnce([]);
    expect(
      (
        await POST(
          request({
            action: "apply",
            revision: 4,
            sourceFingerprint: fingerprint,
            proposalId: proposal.id,
            acknowledged: [fact.id],
          }),
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await POST(
          request({ ...body, edit: { ...edit, confidence: "high", proof: { result: 1 } } }),
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await POST(
          request({ ...body, edit: { ...edit, scope: { tables: ["foreign"], measures: [] } } }),
        )
      ).status,
    ).toBe(409);
    expect(mocks.write).not.toHaveBeenCalled();
  });
});
