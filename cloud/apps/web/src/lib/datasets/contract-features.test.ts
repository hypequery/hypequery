import { describe, expect, it } from "vitest";
import type { AnyDataset } from "@/lib/contracts";
import { CONTRACT_V2_FIXTURE, CONTRACT_V3_FIXTURE } from "./contract-versions.fixtures";
import { datasetTimeSummary } from "./contract-features";

const v2 = CONTRACT_V2_FIXTURE.datasets[0] as AnyDataset;
const v3 = CONTRACT_V3_FIXTURE.datasets[0] as AnyDataset;

describe("datasetTimeSummary", () => {
  it("shows a v2 dataset's time field, without the default full grain set", () => {
    expect(datasetTimeSummary({ ...v2, events: undefined } as AnyDataset)).toBe("Time: createdAt");
  });

  it("lists a v3 dataset's alternate time keys", () => {
    expect(datasetTimeSummary({ ...v3, events: undefined } as AnyDataset)).toBe(
      "Time: createdAt (also shippedAt)",
    );
  });

  it("adds an event dataset's entity and event field", () => {
    expect(datasetTimeSummary(v2)).toBe("Time: createdAt · Event dataset: customerId / status");
    expect(datasetTimeSummary({ ...v2, events: { entity: "customerId" } } as AnyDataset)).toBe(
      "Time: createdAt · Event dataset: customerId",
    );
  });

  it("is null for an untimed, non-event dataset", () => {
    expect(
      datasetTimeSummary({ ...v2, timeField: undefined, events: undefined } as AnyDataset),
    ).toBeNull();
  });
});
