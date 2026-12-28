import type { CloudGatewayRegistryEndpoint } from "@/lib/endpoints/gateway-contract";
import { createEndpointInputExample } from "./schema-example";

export type QueryOptionKind = "dimensions" | "measures";

const print = (value: unknown) => JSON.stringify(value, null, 2);

/** The playground's starting text: the endpoint's example, or nothing when it takes no input. */
export function exampleInput(endpoint: CloudGatewayRegistryEndpoint | undefined) {
  const example = endpoint ? createEndpointInputExample(endpoint) : undefined;
  return example === undefined ? "" : print(example);
}

/** The text as a JSON object, or null when it isn't one. */
function parseObject(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

const names = (value: unknown) =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

/** The dimensions and measures the input names; none while it isn't valid JSON. */
export function selectedOptions(text: string) {
  const input = parseObject(text);
  return { dimensions: names(input?.dimensions), measures: names(input?.measures) };
}

/**
 * The input with a dimension or measure added, or removed when it is there.
 * Text that isn't a JSON object can't be edited in place and shows nothing
 * selected, so it starts again from `example` with the option in it.
 */
export function toggleOption(text: string, example: string, kind: QueryOptionKind, name: string) {
  const edited = parseObject(text);
  const input = edited ?? parseObject(example) ?? {};
  const others = names(input[kind]).filter((option) => option !== name);
  const remove = edited !== null && names(edited[kind]).includes(name);
  return print({ ...input, [kind]: remove ? others : [...others, name] });
}
