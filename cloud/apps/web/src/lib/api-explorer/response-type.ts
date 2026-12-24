import type { CloudGatewayRegistryEndpoint } from "@/lib/endpoints/gateway-contract";
import { schemaToTypeScript } from "./schema-types";

const SCALAR_VALUE = "string | number | boolean | null";

function typeName(value: string) {
  const result = value
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((word) => `${word[0]?.toUpperCase() ?? ""}${word.slice(1)}`)
    .join("");
  return /^[A-Za-z_$]/.test(result) ? result : `Endpoint${result}`;
}

function fieldType(type: string) {
  switch (type) {
    case "string":
    case "timestamp":
      return "string | null";
    case "number":
      // ClickHouse may quote 64-bit integers to preserve their precision.
      return "number | string | null";
    case "boolean":
      return "boolean | null";
    default:
      return SCALAR_VALUE;
  }
}

function propertyName(value: string) {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(value) ? value : JSON.stringify(value);
}

export function createResponseType(
  endpoint: CloudGatewayRegistryEndpoint,
  dimensions: readonly string[],
  measures: readonly string[],
) {
  const name = `${typeName(endpoint.name)}Response`;
  const fields = endpoint.responseFields;
  if (!fields) return `type ${name} = ${schemaToTypeScript(endpoint.outputSchema)};`;

  const fieldNames = [...dimensions, ...measures];
  const selectedFields = fieldNames.flatMap((fieldName) => {
    const field = fields.find((candidate) => candidate.name === fieldName);
    return field ? [`    ${propertyName(field.name)}: ${fieldType(field.type)};`] : [];
  });
  const rowType = selectedFields.length
    ? `{
${selectedFields.join("\n")}
  }`
    : `Record<string, ${SCALAR_VALUE}>`;

  return `type ${name} = {
  data: ${rowType}[];
  meta: {
    rowCount: number;
    pagination?: {
      limit: number;
      offset: number;
      hasMore: boolean;
    };
  };
};`;
}
