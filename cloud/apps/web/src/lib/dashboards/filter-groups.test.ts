import { describe, expect, it } from "vitest";
import {
  filterTreeOf,
  filtersOfTree,
  type FilterTree,
} from "@hypequery/embed/internal/dashboard-lib/filter-groups";
import { tileQuerySchema, type QueryFilter } from "@/lib/analyses/document";

const eq = (name: string, value: string): QueryFilter => ({
  kind: "comparison",
  operator: "eq",
  left: { kind: "reference", name },
  right: { kind: "literal", value },
});
const pro = eq("plan", "Pro");
const us = eq("country", "US");
const mobile = eq("device", "mobile");
const declared = (name: string) => ["plan", "country", "device"].includes(name);
const groups = { groups: true };
/** A tree without its keys, which are new on every read. */
const shape = (tree: FilterTree) =>
  JSON.parse(JSON.stringify(tree, (k, v) => (k === "key" ? undefined : v)));

describe("tile filter groups", () => {
  it("saves any-of conditions as one or, which a tile query takes", () => {
    const tree: FilterTree = {
      join: "or",
      entries: [
        { kind: "condition", key: "a", chip: { filter: "plan", operator: "eq", values: ["Pro"] } },
        {
          kind: "condition",
          key: "b",
          chip: { filter: "country", operator: "eq", values: ["US"] },
        },
      ],
    };
    const filters = filtersOfTree(tree);
    expect(filters).toEqual([{ kind: "logical", operator: "or", operands: [pro, us] }]);
    expect(tileQuerySchema.safeParse({ measures: ["revenue"], filters }).success).toBe(true);
  });

  it("reopens an or of conditions as any-of chips", () => {
    const tree = filterTreeOf(
      [{ kind: "logical", operator: "or", operands: [pro, us] }],
      declared,
      groups,
    );
    expect(shape(tree)).toEqual({
      join: "or",
      entries: [
        { kind: "condition", chip: { filter: "plan", operator: "eq", values: ["Pro"] } },
        { kind: "condition", chip: { filter: "country", operator: "eq", values: ["US"] } },
      ],
    });
    expect(filtersOfTree(tree)).toEqual([{ kind: "logical", operator: "or", operands: [pro, us] }]);
  });

  it("keeps a group beside plain conditions, and round-trips it", () => {
    const saved: QueryFilter[] = [pro, { kind: "logical", operator: "or", operands: [us, mobile] }];
    const tree = filterTreeOf(saved, declared, groups);
    expect(tree.join).toBe("and");
    expect(tree.entries.map((entry) => entry.kind)).toEqual(["condition", "group"]);
    expect(filtersOfTree(tree)).toEqual(saved);
    // Any of: plan is Pro, or all of US and mobile.
    const any: QueryFilter[] = [
      {
        kind: "logical",
        operator: "or",
        operands: [pro, { kind: "logical", operator: "and", operands: [us, mobile] }],
      },
    ];
    const anyTree = filterTreeOf(any, declared, groups);
    expect(anyTree.join).toBe("or");
    expect(anyTree.entries.map((entry) => entry.kind)).toEqual(["condition", "group"]);
    expect(filtersOfTree(anyTree)).toEqual(any);
  });

  it("leaves out conditions with no value, and saves a group of one as that condition", () => {
    const tree: FilterTree = {
      join: "and",
      entries: [
        { kind: "condition", key: "a", chip: { filter: "plan", operator: "eq", values: [] } },
        {
          kind: "group",
          key: "g",
          join: "or",
          conditions: [
            {
              kind: "condition",
              key: "b",
              chip: { filter: "country", operator: "eq", values: ["US"] },
            },
            { kind: "condition", key: "c", chip: { filter: "device", operator: "eq", values: [] } },
          ],
        },
        { kind: "group", key: "h", join: "or", conditions: [] },
      ],
    };
    expect(filtersOfTree(tree)).toEqual([us]);
    expect(filtersOfTree({ ...tree, join: "or" })).toEqual([us]);
  });

  it("keeps shapes the chips can't show as they were saved", () => {
    const negated: QueryFilter = { kind: "logical", operator: "not", operand: pro };
    const deep: QueryFilter = {
      kind: "logical",
      operator: "or",
      operands: [
        pro,
        {
          kind: "logical",
          operator: "and",
          operands: [us, { kind: "logical", operator: "or", operands: [mobile, pro] }],
        },
      ],
    };
    const undeclared: QueryFilter = {
      kind: "logical",
      operator: "or",
      operands: [pro, eq("tier", "gold")],
    };
    for (const filter of [negated, deep, undeclared]) {
      const tree = filterTreeOf([filter], declared, groups);
      expect(tree.entries.map((entry) => entry.kind)).toEqual(["fixed"]);
      expect(filtersOfTree(tree)).toEqual([filter]);
    }
  });

  it("never makes a group where the filter takes plain comparisons only", () => {
    const saved: QueryFilter[] = [pro, { kind: "logical", operator: "or", operands: [us, mobile] }];
    const tree = filterTreeOf(saved, declared, { groups: false });
    expect(tree.join).toBe("and");
    expect(tree.entries.map((entry) => entry.kind)).toEqual(["condition", "fixed"]);
    expect(filterTreeOf([saved[1]!], declared, { groups: false }).join).toBe("and");
  });
});

describe("a tile's own dates in its filter groups", () => {
  const last90: QueryFilter = {
    kind: "comparison",
    operator: "inDateRange",
    left: { kind: "reference", name: "createdAt" },
    right: { kind: "literal", value: "last 90 days" },
  };
  const january: QueryFilter = {
    kind: "logical",
    operator: "and",
    operands: [
      {
        kind: "comparison",
        operator: "gte",
        left: { kind: "reference", name: "createdAt" },
        right: { kind: "literal", value: "2026-01-01" },
      },
      {
        kind: "comparison",
        operator: "lt",
        left: { kind: "reference", name: "createdAt" },
        right: { kind: "literal", value: "2026-02-01" },
      },
    ],
  };
  const dateDeclared = (name: string) => declared(name) || name === "createdAt";
  const dated = { groups: true, dated: (name: string) => name === "createdAt" };

  it("reopens a relative range as a date condition, and saves it back", () => {
    const tree = filterTreeOf([pro, last90], dateDeclared, dated);
    expect(shape(tree)).toEqual({
      join: "and",
      entries: [
        { kind: "condition", chip: { filter: "plan", operator: "eq", values: ["Pro"] } },
        { kind: "condition", chip: { filter: "createdAt", date: { relative: "last 90 days" } } },
      ],
    });
    expect(filtersOfTree(tree)).toEqual([pro, last90]);
  });

  it("keeps fixed days one condition inside an any-of group", () => {
    const saved: QueryFilter[] = [
      pro,
      { kind: "logical", operator: "or", operands: [last90, january] },
    ];
    const tree = filterTreeOf(saved, dateDeclared, dated);
    expect(shape(tree).entries[1]).toEqual({
      kind: "group",
      join: "or",
      conditions: [
        { kind: "condition", chip: { filter: "createdAt", date: { relative: "last 90 days" } } },
        {
          kind: "condition",
          chip: { filter: "createdAt", date: { from: "2026-01-01", to: "2026-01-31" } },
        },
      ],
    });
    expect(filtersOfTree(tree)).toEqual(saved);
    expect(tileQuerySchema.safeParse({ measures: ["revenue"], filters: saved }).success).toBe(true);
  });

  it("leaves a date condition with no range yet out of the query", () => {
    const tree: FilterTree = {
      join: "and",
      entries: [
        { kind: "condition", key: "a", chip: { filter: "createdAt", date: null } },
        { kind: "condition", key: "b", chip: { filter: "plan", operator: "eq", values: ["Pro"] } },
      ],
    };
    expect(filtersOfTree(tree)).toEqual([pro]);
  });

  it("stays text where dates aren't offered, as in a measure's own filter", () => {
    const tree = filterTreeOf([last90], dateDeclared, { groups: false });
    expect(tree.entries.map((entry) => entry.kind)).toEqual(["fixed"]);
    expect(filtersOfTree(tree)).toEqual([last90]);
  });
  it("reopens day bounds chat saved as two filters as one fixed-days condition", () => {
    const [from, to] = (january as unknown as { operands: QueryFilter[] }).operands;
    const tree = filterTreeOf([from!, pro, to!], dateDeclared, dated);
    expect(shape(tree)).toEqual({
      join: "and",
      entries: [
        {
          kind: "condition",
          chip: { filter: "createdAt", date: { from: "2026-01-01", to: "2026-01-31" } },
        },
        { kind: "condition", chip: { filter: "plan", operator: "eq", values: ["Pro"] } },
      ],
    });
    // The list is AND-ed, so saving them as one pair means the same.
    expect(filtersOfTree(tree)).toEqual([january, pro]);
  });

  it("leaves day bounds apart when they aren't one clear range", () => {
    const [from, to] = (january as unknown as { operands: QueryFilter[] }).operands;
    const later = { ...(from as object), right: { kind: "literal", value: "2026-01-15" } };
    const time = { ...(to as object), right: { kind: "literal", value: "2026-02-01T12:00:00Z" } };
    for (const saved of [
      [from!, later as QueryFilter, to!], // bounded twice from below
      [from!, time as QueryFilter], // not a whole day
    ]) {
      const tree = filterTreeOf(saved, dateDeclared, dated);
      expect(tree.entries.some((entry) => entry.kind === "condition" && "date" in entry.chip)).toBe(
        false,
      );
      expect(filtersOfTree(tree)).toEqual(saved);
    }
    // Without dates (a measure's own filter) nothing is paired.
    expect(filtersOfTree(filterTreeOf([from!, to!], dateDeclared, groups))).toEqual([from, to]);
  });
});
