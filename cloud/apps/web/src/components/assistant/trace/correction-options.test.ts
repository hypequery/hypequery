import { describe, expect, it } from "vitest";
import type { ReadingPart } from "@hypequery/embed/internal/ui";
import { fixFrom, glossaryEntryOf, initialValues } from "./correction-options";

const part = {
  id: "measure:revenue",
  kind: "measure",
  label: "Revenue",
  phrase: "revenue",
  state: "defined",
  field: "orders.revenue",
  checks: [{ source: "glossary", found: true, detail: "revenue = amount where status = 'paid'" }],
} as unknown as ReadingPart;

describe("a correction's form", () => {
  it("keeps the whole meaning of a glossary entry that has an equals sign in it", () => {
    expect(glossaryEntryOf(part)).toEqual({
      term: "revenue",
      meaning: "amount where status = 'paid'",
    });
  });

  it("makes the fix it started from, or says what is missing", () => {
    const values = initialValues(part);
    expect(fixFrom("glossary", values, part, "orders")).toEqual({
      target: "glossary",
      term: "revenue",
      meaning: "amount where status = 'paid'",
      field: "orders.revenue",
    });
    expect(() => fixFrom("measure", values, part, "orders")).toThrow("Name it and say");
  });
});
