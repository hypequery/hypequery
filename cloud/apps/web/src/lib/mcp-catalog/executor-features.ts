import type { MCPToolExecutor } from "@hypequery/mcp";

/**
 * Relationship measures on `get_dataset_schema`, only while the executor runs
 * them (`executorSupports("relationship-measures")`).
 *
 * The web deploys ahead of the executor, so the catalog can list a
 * `relationship.measure` (RFC 0015) the running data plane refuses. While it
 * does, the schema leaves those measures out, and any glossary term's field
 * that names one, so an agent never picks them. `query_dataset` is unchanged:
 * the executor still refuses a stale call.
 *
 * Applied per request, after the discovery cache, so the cached catalog and
 * its key don't depend on the executor. The manifest is unchanged.
 */

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const isRelationshipMeasure = (name: unknown) => typeof name === "string" && name.includes(".");

/** The schema without relationship measures, or the same object when it has none. */
export function withoutRelationshipMeasures(schema: Json): Json {
  if (!Array.isArray(schema.measures)) return schema;
  const dropped = new Set(
    schema.measures.flatMap((measure) =>
      isObject(measure) && isRelationshipMeasure(measure.name) ? [measure.name as string] : [],
    ),
  );
  if (dropped.size === 0) return schema;
  const measures = schema.measures.filter(
    (measure) => !(isObject(measure) && dropped.has(measure.name as string)),
  );
  const next: Json = { ...schema, measures };
  if (!Array.isArray(schema.glossary)) return next;
  const glossary = schema.glossary.flatMap((term) => {
    if (!isObject(term) || !Array.isArray(term.fields)) return [term];
    const fields = term.fields.filter((field) => !dropped.has(field as string));
    if (fields.length === term.fields.length) return [term];
    return fields.length > 0 ? [{ ...term, fields }] : [];
  });
  if (glossary.length > 0) next.glossary = glossary;
  else delete next.glossary;
  return next;
}

/** How many relationship measures a dataset's schema lists. */
function relationshipMeasureCount(schema: unknown): number {
  if (!isObject(schema) || !Array.isArray(schema.measures)) return 0;
  return schema.measures.filter(
    (measure) => isObject(measure) && isRelationshipMeasure(measure.name),
  ).length;
}

/**
 * `list_datasets` with each `measureCount` lowered by the relationship
 * measures its schema hides, so the two tools agree (Core counts both from one
 * catalog). Each dataset's schema comes from the cached discovery executor.
 */
async function withoutRelationshipMeasureCounts(
  executor: MCPToolExecutor,
  listing: Json,
  signal: AbortSignal | undefined,
): Promise<Json> {
  if (!Array.isArray(listing.datasets)) return listing;
  let changed = false;
  const datasets = await Promise.all(
    listing.datasets.map(async (dataset) => {
      if (!isObject(dataset) || typeof dataset.name !== "string") return dataset;
      if (typeof dataset.measureCount !== "number") return dataset;
      const schema = await executor.callTool(
        "get_dataset_schema",
        { dataset: dataset.name },
        signal,
      );
      const hidden = schema.isError ? 0 : relationshipMeasureCount(schema.structuredContent);
      if (hidden === 0) return dataset;
      changed = true;
      return { ...dataset, measureCount: Math.max(0, dataset.measureCount - hidden) };
    }),
  );
  return changed ? { ...listing, datasets } : listing;
}

/**
 * Wraps a discovery executor so `get_dataset_schema` lists relationship
 * measures only when `supportsRelationshipMeasures` says the executor runs
 * them, and `list_datasets` counts measures to match. It is asked only for a
 * successful schema or listing.
 */
export function withExecutorFeatures(
  executor: MCPToolExecutor,
  supportsRelationshipMeasures: () => Promise<boolean>,
): MCPToolExecutor {
  return {
    ...executor,
    listTools: (signal) => executor.listTools(signal),
    listPrompts: (signal) => executor.listPrompts(signal),
    getPrompt: (name, args, signal) => executor.getPrompt(name, args, signal),
    getManifestHash: () => executor.getManifestHash(),
    async callTool(name, args, signal) {
      const result = await executor.callTool(name, args, signal);
      if (
        (name !== "get_dataset_schema" && name !== "list_datasets") ||
        result.isError ||
        !isObject(result.structuredContent)
      ) {
        return result;
      }
      const original = result.structuredContent;
      if (await supportsRelationshipMeasures()) return result;
      const value =
        name === "list_datasets"
          ? await withoutRelationshipMeasureCounts(executor, original, signal)
          : withoutRelationshipMeasures(original);
      if (value === original) return result;
      return {
        ...result,
        content: [{ type: "text", text: JSON.stringify(value) }],
        structuredContent: value,
      };
    },
  };
}
