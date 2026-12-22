import type { ProtocolExpression } from "@hypequery/protocol";
import { describe, expect, it } from "vitest";

import {
  formatDecimal,
  formatDuration,
  formatExpression,
  formatValue,
  plural,
  renameReferences,
} from "./format";

const reference = (name: string) => ({ kind: "reference", name });
const literal = (value: unknown) => ({ kind: "literal", value });

describe("formatExpression", () => {
  const expression = (value: unknown) => value as ProtocolExpression;

  it("parenthesises nested arithmetic and logic", () => {
    expect(
      formatExpression(
        expression({
          kind: "binary",
          operator: "multiply",
          left: { kind: "binary", operator: "add", left: reference("a"), right: reference("b") },
          right: literal(2),
        }),
      ),
    ).toBe("(a + b) * 2");
    expect(
      formatExpression(
        expression({
          kind: "logical",
          operator: "or",
          operands: [
            { kind: "comparison", operator: "gt", left: reference("x"), right: literal(1) },
            { kind: "logical", operator: "not", operand: reference("y") },
          ],
        }),
      ),
    ).toBe("x > 1 or not y");
  });

  it("reads every fixed-filter comparison, including value-less 'is set' ones", () => {
    const compare = (operator: string, right?: unknown) =>
      formatExpression(
        expression({
          kind: "comparison",
          operator,
          left: reference("status"),
          ...(right === undefined ? {} : { right: literal(right) }),
        }),
      );
    const pair = { $hypequery: { type: "tuple", values: [1, 10] } };
    const list = { $hypequery: { type: "array", values: ["open", "late"] } };
    expect([
      compare("eq", "open"),
      compare("neq", "open"),
      compare("gt", 1),
      compare("gte", 1),
      compare("lt", 1),
      compare("lte", 1),
      compare("between", pair),
      compare("in", list),
      compare("notIn", list),
      compare("like", "op%"),
      compare("isNull"),
      compare("isNotNull"),
    ]).toEqual([
      "status = 'open'",
      "status ≠ 'open'",
      "status > 1",
      "status ≥ 1",
      "status < 1",
      "status ≤ 1",
      "status between 1 and 10",
      "status in ('open', 'late')",
      "status not in ('open', 'late')",
      "status like 'op%'",
      "status is not set",
      "status is set",
    ]);
  });

  it("formats tagged values as people write them", () => {
    expect(
      formatValue({
        $hypequery: { type: "tuple", version: 1, values: ["2026-01-01", "2026-02-01"] },
      }),
    ).toBe("'2026-01-01' and '2026-02-01'");
    expect(formatValue({ $hypequery: { type: "array", version: 1, values: ["a", "b"] } })).toBe(
      "('a', 'b')",
    );
    expect(
      formatValue({
        $hypequery: { type: "integer", version: 1, bits: 64, signed: true, value: "42" },
      }),
    ).toBe("42");
    expect(
      formatValue({
        $hypequery: { type: "decimal", version: 1, coefficient: "1999", precision: 10, scale: 2 },
      }),
    ).toBe("19.99");
    expect(
      formatValue({
        $hypequery: { type: "decimal", version: 1, coefficient: "-5", precision: 10, scale: 2 },
      }),
    ).toBe("-0.05");
    expect(
      formatValue({
        $hypequery: { type: "date", version: 1, clickhouseType: "Date", value: "2026-01-01" },
      }),
    ).toBe("'2026-01-01'");
  });
});

describe("formatDecimal", () => {
  it("places the point and keeps the sign", () => {
    expect(formatDecimal("1999", 2)).toBe("19.99");
    expect(formatDecimal("5", 3)).toBe("0.005");
    expect(formatDecimal("-5", 1)).toBe("-0.5");
    expect(formatDecimal("-125", 2)).toBe("-1.25");
    expect(formatDecimal("-42", 0)).toBe("-42");
  });
});

describe("renameReferences", () => {
  it("renames references at any depth and keeps unknown names", () => {
    const formula = {
      kind: "binary",
      operator: "divide",
      left: reference("total"),
      right: { kind: "call", function: "nullIfZero", args: [reference("count")] },
    } as unknown as ProtocolExpression;
    expect(formatExpression(renameReferences(formula, new Map([["total", "revenue"]])))).toBe(
      "revenue / nullIfZero(count)",
    );
  });
});

describe("quantities", () => {
  it("pluralises counts and picks the largest whole duration unit", () => {
    expect(plural(1, "measure")).toBe("1 measure");
    expect(plural(0, "measure")).toBe("0 measures");
    expect(formatDuration(86_400 * 2)).toBe("2 days");
    expect(formatDuration(3_600)).toBe("1 hour");
    expect(formatDuration(120)).toBe("2 minutes");
    expect(formatDuration(45)).toBe("45 seconds");
  });
});
