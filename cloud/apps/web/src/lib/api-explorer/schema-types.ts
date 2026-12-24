import type { ProtocolSchema } from "@hypequery/protocol";

const literalType = (value: unknown) => JSON.stringify(value) ?? "unknown";

function nestedType(schema: ProtocolSchema, depth: number): string {
  const indentation = "  ".repeat(depth);
  const childIndentation = "  ".repeat(depth + 1);
  switch (schema.kind) {
    case "any":
      return "unknown";
    case "void":
      return "void";
    case "null":
      return "null";
    case "boolean":
      return "boolean";
    case "string":
      return "string";
    case "number":
    case "integer":
      return "number";
    case "literal":
      return literalType(schema.value);
    case "enum":
      return schema.values.map(literalType).join(" | ") || "never";
    case "array": {
      const item = nestedType(schema.items, depth);
      return schema.items.kind === "union" ? `(${item})[]` : `${item}[]`;
    }
    case "record":
      return `Record<string, ${nestedType(schema.values, depth)}>`;
    case "union":
      return schema.variants.map((variant) => nestedType(variant, depth)).join(" | ") || "never";
    case "object": {
      const required = new Set<string>(schema.required);
      const properties = Object.entries(schema.properties);
      if (!properties.length) return "Record<string, never>";
      const lines = properties.map(([name, property]) => {
        const key = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) ? name : JSON.stringify(name);
        const description = property.description
          ? `${childIndentation}/** ${property.description.replaceAll("*/", "* / ")} */\n`
          : "";
        return `${description}${childIndentation}${key}${required.has(name) ? "" : "?"}: ${nestedType(property, depth + 1)};`;
      });
      return `{\n${lines.join("\n")}\n${indentation}}`;
    }
  }
}

export const schemaToTypeScript = (schema: ProtocolSchema) => nestedType(schema, 0);
export function schemaKindLabel(schema: ProtocolSchema): string {
  switch (schema.kind) {
    case "array":
      return `${schemaKindLabel(schema.items)}[]`;
    case "object":
      return "object";
    case "record":
      return `record<${schemaKindLabel(schema.values)}>`;
    case "union":
      return schema.variants.map(schemaKindLabel).join(" | ");
    case "literal":
      return literalType(schema.value);
    case "enum":
      return "enum";
    default:
      return schema.kind;
  }
}
