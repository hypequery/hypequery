import {
  PROTOCOL_DEPLOYMENT_IDENTITY_DOMAIN,
  PROTOCOL_DEPLOYMENT_V3_IDENTITY_DOMAIN,
  prepareProtocolDeploymentContract,
  prepareProtocolDeploymentContractV3,
} from "@hypequery/protocol";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  contractExpressionExtension,
  contractFingerprintJson,
  datasetAllowedFilters,
  datasetAlternateTimeFields,
  datasetGrains,
  datasetSegments,
  datasetTimeKeys,
  isBaseMeasure,
  isDatasetV3,
  isTimeMeasure,
  prepareAuthoredContract,
  upgradeContract2To3,
} from ".";
import { CONTRACT_V2_FIXTURE, CONTRACT_V3_FIXTURE } from "./contracts.fixtures";

const v2 = prepareProtocolDeploymentContract(CONTRACT_V2_FIXTURE).contract;
const v3 = prepareProtocolDeploymentContractV3(CONTRACT_V3_FIXTURE).contract;
const [v2Dataset] = v2.datasets;
const [v3Dataset] = v3.datasets;

describe("contract accessors", () => {
  it("read the filter allow-list from either version", () => {
    expect(datasetAllowedFilters(v2Dataset!).map((filter) => filter.name)).toEqual(["status"]);
    expect(datasetAllowedFilters(v3Dataset!).map((filter) => filter.name)).toEqual(["status"]);
  });

  it("read segments and alternate time fields, empty on contract 2", () => {
    expect(datasetSegments(v2Dataset!)).toEqual([]);
    expect(datasetSegments(v3Dataset!).map((segment) => segment.name)).toEqual(["enterprise"]);
    expect(datasetAlternateTimeFields(v2Dataset!)).toEqual([]);
    expect(datasetAlternateTimeFields(v3Dataset!)).toEqual(["shippedAt"]);
  });

  it("list time keys with the time field first", () => {
    expect(datasetTimeKeys(v2Dataset!)).toEqual(["createdAt"]);
    expect(datasetTimeKeys(v3Dataset!)).toEqual(["createdAt", "shippedAt"]);
    const untimed = { ...v2Dataset!, timeField: undefined };
    expect(datasetTimeKeys(untimed)).toEqual([]);
    expect(datasetGrains(untimed)).toEqual([]);
  });

  it("allow every query grain, sub-day included, on either version", () => {
    const all = ["minute", "hour", "day", "week", "month", "quarter", "year"];
    expect(datasetGrains(v2Dataset!)).toEqual(all);
    expect(datasetGrains(v3Dataset!)).toEqual(all);
  });

  it("select expression extension 2 for contract 3", () => {
    expect(contractExpressionExtension(v2)).toBe(1);
    expect(contractExpressionExtension(v3)).toBe(2);
  });

  it("tell base measures from window and shift measures", () => {
    expect(isDatasetV3(v2Dataset!)).toBe(false);
    expect(isDatasetV3(v3Dataset!)).toBe(true);
    expect(v3Dataset!.measures.filter(isBaseMeasure).map((m) => m.name)).toEqual(["revenue"]);
    expect(v3Dataset!.measures.filter(isTimeMeasure).map((m) => m.name)).toEqual([
      "revenue7d",
      "revenuePriorYear",
    ]);
  });
});

function identityUnder(domain: string, canonical: string) {
  return createHash("sha256").update(domain).update(canonical).digest("hex");
}

describe("upgradeContract2To3", () => {
  it("renames filters to allowedFilters and changes nothing else", () => {
    const upgraded = upgradeContract2To3(v2);
    expect(upgraded.version).toBe(3);
    const [dataset] = upgraded.datasets;
    expect(dataset).not.toHaveProperty("filters");
    expect(dataset!.allowedFilters).toEqual(v2Dataset!.filters);
    expect({ ...dataset!, allowedFilters: undefined }).toEqual({
      ...v2Dataset!,
      filters: undefined,
    });
  });

  it("returns a contract 3 unchanged", () => {
    expect(upgradeContract2To3(v3)).toBe(v3);
  });

  it("identifies under v3 once a contract 3 feature is added", () => {
    const upgraded = upgradeContract2To3(v2);
    const withWindow = {
      ...upgraded,
      datasets: upgraded.datasets.map((dataset) => ({
        ...dataset,
        measures: [
          ...dataset.measures,
          {
            kind: "window" as const,
            requiresTimeRange: true as const,
            name: "revenue7d",
            measure: "revenue",
            trailing: { amount: 7, unit: "day" as const },
          },
        ],
      })),
    };
    const prepared = prepareProtocolDeploymentContractV3(withWindow);
    expect(prepared.contract.version).toBe(3);
    expect(prepared.identity).toBe(
      identityUnder(PROTOCOL_DEPLOYMENT_V3_IDENTITY_DOMAIN, prepared.canonical),
    );
    expect(prepareAuthoredContract(withWindow).identity).toBe(prepared.identity);
  });

  it("keeps the contract 2 identity when the upgrade uses no contract 3 feature", () => {
    const original = prepareProtocolDeploymentContract(v2);
    // Core's lowest-version rule: a featureless contract 3 is not valid as contract 3.
    expect(() => prepareProtocolDeploymentContractV3(upgradeContract2To3(v2))).toThrow();
    const authored = prepareAuthoredContract(upgradeContract2To3(v2));
    expect(authored.contract.version).toBe(2);
    expect(authored.identity).toBe(original.identity);
    expect(authored.identity).toBe(
      identityUnder(PROTOCOL_DEPLOYMENT_IDENTITY_DOMAIN, original.canonical),
    );
  });
});

describe("prepareAuthoredContract", () => {
  it("stores a contract 3 with contract 3 features as contract 3", () => {
    const authored = prepareAuthoredContract(CONTRACT_V3_FIXTURE);
    expect(authored.contract.version).toBe(3);
    expect(authored.identity).toBe(
      prepareProtocolDeploymentContractV3(CONTRACT_V3_FIXTURE).identity,
    );
  });

  it("accepts an empty draft in the contract 3 shape", () => {
    const authored = prepareAuthoredContract({
      kind: "hypequery-deployment",
      version: 3,
      datasets: [],
    });
    expect(authored.contract).toEqual({ kind: "hypequery-deployment", version: 2, datasets: [] });
  });
});

describe("approximate markers", () => {
  const merged = {
    ...CONTRACT_V2_FIXTURE,
    datasets: [
      {
        ...CONTRACT_V2_FIXTURE.datasets[0],
        measures: [
          ...CONTRACT_V2_FIXTURE.datasets[0].measures,
          {
            name: "visitors",
            aggregation: "merge",
            field: "visitors",
            stateFunction: "uniq",
            filters: [],
          },
          {
            kind: "derived",
            name: "revenuePerVisitor",
            uses: [
              { alias: "r", measure: "revenue" },
              { alias: "v", measure: "visitors" },
            ],
            expression: {
              kind: "binary",
              operator: "divide",
              left: { kind: "reference", name: "r" },
              right: { kind: "reference", name: "v" },
            },
          },
        ],
      },
    ],
  };
  const v2Merged = prepareProtocolDeploymentContract(merged);

  it("marks a merge of estimated states, and what derives from it, in the contract 3 shape", () => {
    const [dataset] = upgradeContract2To3(v2Merged.contract).datasets;
    const marked = Object.fromEntries(
      dataset!.measures.map((measure) => [measure.name, "approximate" in measure]),
    );
    expect(marked).toEqual({ revenue: false, visitors: true, revenuePerVisitor: true });
  });

  it("lowers back to the same contract 2 identity", () => {
    expect(prepareAuthoredContract(upgradeContract2To3(v2Merged.contract)).identity).toBe(
      v2Merged.identity,
    );
  });
});

describe("contractFingerprintJson", () => {
  it("is the same for a contract 2 and its contract 3 shape", () => {
    expect(contractFingerprintJson(upgradeContract2To3(v2))).toBe(contractFingerprintJson(v2));
  });

  it("changes when the model gains a contract 3 feature", () => {
    expect(contractFingerprintJson(v3)).not.toBe(contractFingerprintJson(v2));
  });
});
