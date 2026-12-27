import type { ProtocolSchema } from "@hypequery/protocol";
import type { CloudGatewayRegistryEndpoint } from "@/lib/endpoints/gateway-contract";
import { datasetQueryCapabilities } from "./dataset-capabilities";

function hasDefault(
  schema: ProtocolSchema,
): schema is Exclude<ProtocolSchema, { readonly kind: "void" }> & { readonly default: unknown } {
  return "default" in schema && schema.default !== undefined;
}

function numberExample(schema: Extract<ProtocolSchema, { readonly kind: "number" | "integer" }>) {
  if (schema.minimum !== undefined) return schema.minimum;
  if (schema.exclusiveMinimum !== undefined)
    return schema.kind === "integer"
      ? Math.floor(schema.exclusiveMinimum) + 1
      : schema.exclusiveMinimum + 0.1;
  if (schema.maximum !== undefined && schema.maximum < 0) return schema.maximum;
  if (schema.exclusiveMaximum !== undefined && schema.exclusiveMaximum <= 0)
    return schema.kind === "integer"
      ? Math.ceil(schema.exclusiveMaximum) - 1
      : schema.exclusiveMaximum - 0.1;
  return 0;
}

export function createSchemaExample(schema: ProtocolSchema): unknown {
  if (hasDefault(schema)) return schema.default;
  switch (schema.kind) {
    case "any":
      return {};
    case "void":
      return undefined;
    case "null":
      return null;
    case "boolean":
      return false;
    case "string":
      return schema.minLength ? "x".repeat(schema.minLength) : "";
    case "number":
    case "integer":
      return numberExample(schema);
    case "literal":
      return schema.value;
    case "enum":
      return schema.values[0] ?? null;
    case "array":
      return Array.from({ length: schema.minItems ?? 0 }, () => createSchemaExample(schema.items));
    case "object": {
      const example: Record<string, unknown> = {};
      for (const name of schema.required) {
        const property = schema.properties[name];
        if (property) example[name] = createSchemaExample(property);
      }
      for (const [name, property] of Object.entries(schema.properties)) {
        if (!(name in example) && hasDefault(property)) example[name] = property.default;
      }
      return example;
    }
    case "record":
      return {};
    case "union":
      return schema.variants[0] ? createSchemaExample(schema.variants[0]) : null;
  }
}

export function createEndpointInputExample(endpoint: CloudGatewayRegistryEndpoint): unknown {
  const example = createSchemaExample(endpoint.inputSchema);
  const capabilities = endpoint.tags.includes("datasets")
    ? datasetQueryCapabilities(endpoint.inputSchema)
    : null;
  if (!capabilities || typeof example !== "object" || example === null || Array.isArray(example))
    return example;
  // A query must select something: the first measure, or a dimension where there are none.
  const measures = capabilities.measures.slice(0, 1);
  const dimensions = measures.length ? [] : capabilities.dimensions.slice(0, 1);
  return {
    ...example,
    ...(capabilities.dimensions.length ? { dimensions } : {}),
    ...(capabilities.measures.length ? { measures } : {}),
    ...(capabilities.filters.length ? { filters: [] } : {}),
  };
}
