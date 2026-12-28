import type { ProtocolSchema } from "@hypequery/protocol";

/** A field's limits and default in a few words: "default 100 · ≤ 1000". */
export function schemaConstraints(schema: ProtocolSchema) {
  const values: string[] = [];
  if ("default" in schema && schema.default !== undefined) {
    values.push(`default ${JSON.stringify(schema.default)}`);
  }
  if (schema.kind === "string") {
    if (schema.minLength !== undefined) values.push(`min ${schema.minLength}`);
    if (schema.maxLength !== undefined) values.push(`max ${schema.maxLength}`);
  }
  if (schema.kind === "number" || schema.kind === "integer") {
    if (schema.minimum !== undefined) values.push(`≥ ${schema.minimum}`);
    if (schema.exclusiveMinimum !== undefined) values.push(`> ${schema.exclusiveMinimum}`);
    if (schema.maximum !== undefined) values.push(`≤ ${schema.maximum}`);
    if (schema.exclusiveMaximum !== undefined) values.push(`< ${schema.exclusiveMaximum}`);
  }
  if (schema.kind === "array") {
    if (schema.minItems !== undefined) values.push(`min ${schema.minItems} items`);
    if (schema.maxItems !== undefined) values.push(`max ${schema.maxItems} items`);
  }
  return values.join(" · ");
}

function stringOptions(schema: ProtocolSchema): string[] {
  if (schema.kind === "literal" && typeof schema.value === "string") return [schema.value];
  if (schema.kind === "enum")
    return schema.values.filter((value): value is string => typeof value === "string");
  if (schema.kind === "union") return schema.variants.flatMap(stringOptions);
  return [];
}

/** The `filters` input as one readable type, in place of a variant per field and operator. */
export function conciseFiltersType(schema: ProtocolSchema) {
  if (schema.kind !== "array") return null;
  const variants = schema.items.kind === "union" ? schema.items.variants : [schema.items];
  const operators = [
    ...new Set(
      variants.flatMap((variant) => {
        if (variant.kind !== "object") return [];
        const operator = Object.entries(variant.properties).find(
          ([name]) => name === "operator",
        )?.[1];
        return operator ? stringOptions(operator) : [];
      }),
    ),
  ];
  if (!operators.length) return null;
  return `{
  field: string;
  operator: ${operators.map((operator) => JSON.stringify(operator)).join(" | ")};
  value: unknown;
}[]`;
}
