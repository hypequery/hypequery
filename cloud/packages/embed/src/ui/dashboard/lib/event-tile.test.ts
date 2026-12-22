import { describe, expect, it } from "vitest";
import { analysisDocumentSchema, type AnalysisDocument } from "./document";
import {
  eventOperationSchema,
  MAX_EVENT_TILES,
  withEventTile,
  withoutEventTile,
  type EventOperation,
} from "./event-tile";

/** AN-V3: funnel and retention tiles in the analysis document. */

const ref = (name: string) => ({ kind: "reference", name });
const eq = (name: string, value: string) => ({
  kind: "comparison",
  operator: "eq",
  left: ref(name),
  right: { kind: "literal", value },
});
const range = [
  {
    kind: "comparison",
    operator: "inDateRange",
    left: ref("occurredAt"),
    right: { kind: "literal", value: "last 90 days" },
  },
];
const funnel: EventOperation = {
  kind: "funnel",
  steps: [
    { name: "signed_up", where: [eq("eventName", "signup")] },
    { name: "first_query", where: [eq("eventName", "query_run")] },
  ],
  window: "7 day",
  filters: range,
};
const retention: EventOperation = {
  kind: "retention",
  start: { where: [eq("eventName", "signup")] },
  return: { where: [eq("eventName", "query_run")] },
  grain: "week",
  periods: 8,
  filters: range,
};

const document: AnalysisDocument = {
  version: 1,
  title: "Activation",
  tiles: [
    {
      id: "t1",
      title: "Signups",
      dataset: "activity",
      query: { measures: ["events"] },
      chart: { type: "kpi", y: ["events"] },
    },
  ],
  filters: [],
};

describe("event tiles", () => {
  it("are accepted beside dataset tiles", () => {
    const withBoth = withEventTile(
      withEventTile(document, {
        title: "Signup funnel",
        dataset: "activity",
        operation: funnel,
      }),
      { title: "Weekly retention", dataset: "activity", operation: retention },
    );
    const parsed = analysisDocumentSchema.parse(withBoth);
    expect(parsed.eventTiles?.map((tile) => tile.operation.kind)).toEqual(["funnel", "retention"]);
    // Ids stay unique across both kinds.
    const ids = [...parsed.tiles, ...(parsed.eventTiles ?? [])].map((tile) => tile.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("leave a document without them as it was", () => {
    expect(analysisDocumentSchema.parse(document)).not.toHaveProperty("eventTiles");
  });

  it("are removed by id, and the member goes when none are left", () => {
    const one = withEventTile(document, { title: "F", dataset: "activity", operation: funnel });
    const id = one.eventTiles![0]!.id;
    expect(withoutEventTile(one, id)).not.toHaveProperty("eventTiles");
  });

  it.each([
    ["one step", { ...funnel, steps: funnel.steps.slice(0, 1) }],
    ["a plural window", { ...funnel, window: "7 days" }],
    ["a dataset in the operation", { ...funnel, dataset: "activity" }],
    ["53 periods", { ...retention, periods: 53 }],
    ["a funnel field on retention", { ...retention, window: "7 day" }],
    ["no filters", { ...funnel, filters: [] }],
  ])("refuse %s", (_label, operation) => {
    expect(eventOperationSchema.safeParse(operation).success).toBe(false);
  });

  it("are bounded in number", () => {
    let many = document;
    for (let index = 0; index <= MAX_EVENT_TILES; index += 1)
      many = withEventTile(many, {
        title: `F${index}`,
        dataset: "activity",
        operation: funnel,
      });
    expect(analysisDocumentSchema.safeParse(many).success).toBe(false);
  });
});
