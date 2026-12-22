import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";

/**
 * A supported table of the schema, by its name there. Kept apart from
 * `gates.ts` because client components reach it through the dataset edits,
 * and `gates.ts` imports the server-only ClickHouse client.
 */
export const supportedTable = (schema: DiscoveredSchema, name: string) =>
  schema.tables.find((item) => item.name === name && item.supported);
