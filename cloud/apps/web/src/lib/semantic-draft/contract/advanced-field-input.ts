import { z } from "zod";
import { DEFAULT_PROTOCOL_DEPLOYMENT_LIMITS } from "@hypequery/protocol";

export const TIME_UNITS = ["minute", "hour", "day", "week", "month", "quarter", "year"] as const;
export const SQL_AGGREGATIONS = [
  "count",
  "sum",
  "countDistinct",
  "avg",
  "min",
  "max",
  "argMax",
  "argMin",
  "percentile",
  "stddev",
  "variance",
] as const;
const text = z.string().max(DEFAULT_PROTOCOL_DEPLOYMENT_LIMITS.maxTextBytes);
const identifier = text.regex(
  /^[A-Za-z_][A-Za-z0-9_]*$/,
  "Use a name with letters, numbers and underscores.",
);

/** Text values stay editable while incomplete; parsing happens at Apply. */
export const advancedFieldSchema = z
  .object({
    kind: z.enum(["sql-measure", "sql-dimension", "window", "shift"]),
    originalName: identifier.optional(),
    name: identifier,
    label: text,
    description: text,
    sql: text,
    outputType: z.enum(["number", "string", "boolean", "timestamp"]),
    dependencies: z.array(identifier).max(DEFAULT_PROTOCOL_DEPLOYMENT_LIMITS.maxDatasetItems),
    aggregation: z.enum(SQL_AGGREGATIONS),
    field: text,
    argField: text,
    level: text,
    measure: text,
    windowMode: z.enum(["trailing", "toDate", "cumulative"]),
    amount: text,
    unit: z.enum(TIME_UNITS),
    filterable: z.boolean(),
    groupable: z.boolean(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const issue = (path: string, message: string) =>
      ctx.addIssue({ code: "custom", path: [path], message });
    if (value.kind.startsWith("sql-")) {
      if (!value.sql.trim()) issue("sql", "Enter a SQL expression.");
      if (new Set(value.dependencies).size !== value.dependencies.length)
        issue("dependencies", "Choose each dependency once.");
      if (value.kind === "sql-measure" && !value.field)
        issue("field", "Choose a field for the measure.");
      if (value.kind === "sql-measure") {
        if ((value.aggregation === "argMin" || value.aggregation === "argMax") && !value.argField)
          issue("argField", "Choose a selection column.");
        if (
          value.aggregation === "percentile" &&
          (!value.level.trim() ||
            !Number.isFinite(Number(value.level)) ||
            Number(value.level) < 0 ||
            Number(value.level) > 1)
        )
          issue("level", "Enter a percentile between 0 and 1.");
      }
    } else {
      if (!value.measure) issue("measure", "Choose a base measure.");
      if (value.kind === "shift" || value.windowMode === "trailing") {
        if (
          !/^\d+$/.test(value.amount) ||
          !Number.isSafeInteger(Number(value.amount)) ||
          Number(value.amount) < 1
        )
          issue("amount", "Enter a positive whole number.");
      } else if (value.windowMode === "toDate" && value.unit === "minute") {
        issue("unit", "To-date windows start at hour or a larger unit.");
      }
    }
  });
export type AdvancedFieldInput = z.infer<typeof advancedFieldSchema>;
export function newAdvancedField(kind: AdvancedFieldInput["kind"]): AdvancedFieldInput {
  return {
    kind,
    name: "",
    label: "",
    description: "",
    sql: "",
    outputType: "number",
    dependencies: [],
    aggregation: "sum",
    field: "",
    argField: "",
    level: "0.95",
    measure: "",
    windowMode: "trailing",
    amount: "7",
    unit: "day",
    filterable: true,
    groupable: true,
  };
}
