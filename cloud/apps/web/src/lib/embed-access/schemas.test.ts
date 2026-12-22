import { describe, expect, it } from "vitest";
import {
  DEFAULT_EMBED_LIMITS,
  embedPermissionSetInputSchema,
  embedPermissionSetUpdateSchema,
  resolveEmbedLimits,
} from "./schemas";

const valid = {
  name: "shipper",
  label: "Shipper",
  datasets: {
    shipments: { dimensions: ["region", "carrier"], measures: "*" },
  },
};

describe("permission set input", () => {
  it("applies defaults and sorts field lists", () => {
    expect(embedPermissionSetInputSchema.parse(valid)).toEqual({
      ...valid,
      datasets: { shipments: { dimensions: ["carrier", "region"], measures: "*" } },
      starterPrompts: [],
      allowExport: false,
      showQuery: true,
      modelTier: "standard",
      limits: DEFAULT_EMBED_LIMITS,
    });
  });

  it("accepts * for every published dataset, and nothing else in its place", () => {
    expect(embedPermissionSetInputSchema.parse({ ...valid, datasets: "*" }).datasets).toBe("*");
    expect(embedPermissionSetInputSchema.safeParse({ ...valid, datasets: "all" }).success).toBe(
      false,
    );
  });

  it.each([
    ["an uppercase name", { ...valid, name: "Shipper" }],
    [
      "a malformed dataset name",
      { ...valid, datasets: { "ship ments": { dimensions: "*", measures: "*" } } },
    ],
    [
      "a qualified field",
      { ...valid, datasets: { shipments: { dimensions: ["customer.segment"], measures: "*" } } },
    ],
    [
      "duplicate fields",
      { ...valid, datasets: { shipments: { dimensions: ["a", "a"], measures: "*" } } },
    ],
    ["a missing field kind", { ...valid, datasets: { shipments: { dimensions: "*" } } }],
    ["an unknown key", { ...valid, publicAccess: true }],
    ["too many starter prompts", { ...valid, starterPrompts: Array(7).fill("Why?") }],
    [
      "a negative limit",
      { ...valid, limits: { messagesPerUserPerDay: -1, messagesPerTenantPerDay: 1 } },
    ],
  ])("refuses %s", (_, input) => {
    expect(embedPermissionSetInputSchema.safeParse(input).success).toBe(false);
  });

  it("fills message limits left unset with the defaults when read", () => {
    const limits = { messagesPerUserPerDay: 5, messagesPerTenantPerDay: 50 };
    expect(embedPermissionSetInputSchema.parse({ ...valid, limits }).limits).toEqual(limits);
    expect(resolveEmbedLimits(limits)).toEqual(limits);
    expect(resolveEmbedLimits({})).toEqual(DEFAULT_EMBED_LIMITS);
  });

  it("requires the revision an update was edited from and never renames", () => {
    const update = { label: valid.label, datasets: valid.datasets };
    expect(embedPermissionSetUpdateSchema.safeParse(update).success).toBe(false);
    expect(
      embedPermissionSetUpdateSchema.safeParse({ ...update, expectedRevision: 3 }).success,
    ).toBe(true);
    expect(
      embedPermissionSetUpdateSchema.safeParse({ ...update, name: "x", expectedRevision: 3 })
        .success,
    ).toBe(false);
  });
});
