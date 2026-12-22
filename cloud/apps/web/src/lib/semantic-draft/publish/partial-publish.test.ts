import { beforeEach, expect, it, vi } from "vitest";
import { prepareProtocolDeploymentContract } from "@hypequery/protocol";
import {
  measureCheckFingerprint,
  type MeasureCheck,
} from "@hypequery/onboard-engine/measure-checks";
import type { SemanticDraft } from "../draft/draft-record";
import type { ProvisionedDeploymentTarget } from "@/lib/projects/provisioning";

const mocks = vi.hoisted(() => ({ gates: vi.fn() }));
vi.mock("@/lib/semantic-draft/evidence/ledger-store", () => ({ readDraftLedger: async () => [] }));
vi.mock("@/lib/control-plane/active-contract", () => ({
  readPublishedDeploymentContract: async () => null,
}));
vi.mock("./publish", async () => {
  const { prepareProtocolDeploymentContract } = await import("@hypequery/protocol");
  return {
    draftIdentityOf: (contract: unknown) => prepareProtocolDeploymentContract(contract).identity,
    publishGates: mocks.gates,
  };
});
import { partialPublishGates } from "./partial-publish";

const contract = prepareProtocolDeploymentContract({
  kind: "hypequery-deployment",
  version: 2,
  datasets: [
    {
      name: "orders",
      source: "orders",
      tenant: { kind: "not-required" },
      dimensions: [],
      filters: [],
      relationships: [],
      description: "Orders",
      measures: ["good", "held"].map((name) => ({
        name,
        aggregation: "sum",
        field: "amount",
        filters: [],
        label: name,
        description: name,
      })),
    },
  ],
}).contract;
const draft = {
  contract,
  schema: { database: "default", tables: [], truncated: false },
  deploymentDraftId: "draft",
  onboardingResolutions: [],
  revision: 1,
  businessProfile: { glossary: [{ term: "good", meaning: "A measure that passes" }] },
} as unknown as SemanticDraft;
const target = {
  project: { id: "env", currentRevision: null },
} as unknown as ProvisionedDeploymentTarget;
const cells = (model: typeof contract, skipGood = false): MeasureCheck[] =>
  model.datasets.flatMap((dataset) =>
    dataset.measures.flatMap((measure) =>
      (["M1", "M2"] as const).map((check) => ({
        check,
        dataset: String(dataset.name),
        measure: String(measure.name),
        applicable: true,
        outcome: measure.name === "held" || skipGood ? ("skipped" as const) : ("passed" as const),
        reason: "Synthetic independent-query result",
        fingerprint: measureCheckFingerprint(model, draft.schema),
        proof:
          measure.name === "held" || skipGood
            ? null
            : { sql: "SELECT fixture", result: { value: "2" }, at: "2026-10-24T00:00:00Z" },
      })),
    ),
  );
beforeEach(() => {
  vi.clearAllMocks();
});

it("checks the exact projection even when an unrelated issue blocks the full model", async () => {
  mocks.gates.mockImplementation(async (_target, model) => ({
    bundle: { releaseIdentity: "release" },
    gates:
      model.datasets[0].measures.length === 2
        ? [
            {
              gate: "schema",
              ok: false,
              issues: [{ path: "$.datasets[0].measures[1]", message: "Pending business issue" }],
            },
            {
              gate: "execution",
              ok: false,
              issues: [{ path: "$", message: "Fix the earlier checks first." }],
              measureChecks: cells(model),
            },
          ]
        : [{ gate: "execution", ok: true, issues: [], measureChecks: cells(model) }],
  }));
  const result = await partialPublishGates(target, draft, "user");
  expect(result.bundle).not.toBeNull();
  expect(result.selection.ready).toEqual([{ dataset: "orders", measure: "good" }]);
  expect(
    mocks.gates.mock.calls[1]?.[1].datasets[0].measures.map(
      (measure: { name: string }) => measure.name,
    ),
  ).toEqual(["good"]);
  // The subset is released with the draft's whole business profile.
  for (const call of mocks.gates.mock.calls)
    expect(call[5]).toEqual({ businessProfile: draft.businessProfile });
});

it("invalidates earlier passes when the exact subset's newer check is unavailable", async () => {
  mocks.gates.mockImplementation(async (_target, model) => ({
    bundle: { releaseIdentity: "release" },
    gates: [
      {
        gate: "execution",
        ok: true,
        issues: [],
        measureChecks: cells(model, model.datasets[0].measures.length === 1),
      },
    ],
  }));
  const result = await partialPublishGates(target, draft, "user");
  expect(result.bundle).toBeNull();
  expect(result.selection.contract).toBeNull();
  expect(
    result.fullChecks
      .filter((check) => check.measure === "good")
      .every((check) => check.outcome === "skipped" && !check.proof),
  ).toBe(true);
});
