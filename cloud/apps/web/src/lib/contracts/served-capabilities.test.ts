import { describe, expect, it } from "vitest";
import {
  QUERY_SURFACES,
  queryFieldsFor,
  SERVED_GRAINS,
  SERVED_QUERY_FIELDS,
  servedGrains,
} from "./served-capabilities";

describe("served capabilities", () => {
  it("gives every query field a handling on every surface", () => {
    for (const row of Object.values(SERVED_QUERY_FIELDS))
      expect(Object.keys(row).sort()).toEqual([...QUERY_SURFACES].sort());
  });

  it("leaves the dataset and kind to every route", () => {
    for (const surface of QUERY_SURFACES)
      expect(queryFieldsFor(surface, "endpoint")).toEqual(["kind", "dataset"]);
  });

  it("serves every extension 2 field on REST, and segments on MCP", () => {
    expect(queryFieldsFor("rest", "unmapped")).toEqual([]);
    expect(queryFieldsFor("mcp", "unmapped")).toEqual([
      "timeKey",
      "fill",
      "calculations",
      "limitBy",
      "other",
    ]);
  });

  it("serves chat everything but paging and meta, which run_query doesn't take", () => {
    expect(queryFieldsFor("chat", "unmapped")).toEqual(["offset", "includeMeta"]);
  });

  it("serves sub-day grains on REST, MCP and OpenAPI, and none without a time field", () => {
    expect(servedGrains("rest", { timeField: "createdAt" })).toContain("minute");
    expect(SERVED_GRAINS.chat).toEqual(["day", "week", "month", "quarter", "year"]);
    expect(SERVED_GRAINS.clientContract).toEqual(SERVED_GRAINS.chat);
    expect(servedGrains("rest", {})).toEqual([]);
  });
});
