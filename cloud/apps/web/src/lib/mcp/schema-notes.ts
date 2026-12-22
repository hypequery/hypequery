import { createHash } from "node:crypto";
import type { MCPToolExecutor } from "@hypequery/mcp";
import { datasetTimeKeys, type AnyContract, type AnyDataset } from "@/lib/contracts";
import type { ProtocolDatasetFilter } from "@hypequery/protocol";
import { defaultFilterOperators } from "@/lib/filter-operators";
import { ledgerContext, type OnboardingEntry } from "@/lib/semantic-draft/ledger/ledger";
import { glossaryEntries } from "@/lib/semantic-draft/documents/documents";
import type { BusinessProfile } from "@/lib/semantic-draft/draft/business-profile";

/**
 * Caveats and glossary terms on `get_dataset_schema`.
 *
 * The first-party assistant reads each measure's confidence and caveats
 * (`ledgerContext`) and the business glossary with every Published chat. An
 * external agent reached only Core's catalog, so it could quote a number the
 * team knows is provisional, or miss that "churn" means a particular measure.
 * This adds both to the schema it already reads before querying.
 *
 * What a caller sees depends on who they are:
 * - Team members and credentials get a measure's caveats as the assistant
 *   does: the confidence review's reasons and the onboarding claims behind
 *   them. Never the evidence or proof, which can quote sample rows.
 * - A tenant's end user gets the confidence level and a generic caveat only.
 *   Onboarding claims are the team's notes and can name fields the end user
 *   can't see or other customers' values.
 *
 * Glossary terms come from the release's business context, which is the
 * organisation's own notes (decision 0024 §1): the caller passes an empty
 * profile for a tenant-scoped caller or an end user. Terms are narrowed to the
 * fields this caller can see. Neither is cached with the catalog; both are
 * read when a schema is asked for.
 *
 * Two facts Core's catalog leaves out are added from the release itself,
 *on either contract version and whether or not the notes load:
 * `timeKeys`, the time axes a contract 3 dataset declares beyond its
 * `timeDimension`, and `events`, who acts and what happened on an event
 * dataset (RFC 0027). Both name only fields this caller can see. Segments,
 * window and shift measures and approximate measures are already in Core's
 * catalog.
 */

export interface McpSchemaNotes {
  readonly ledger: readonly OnboardingEntry[];
  readonly profile: BusinessProfile;
}

export type McpSchemaNotesAudience = "member" | "end-user";

const CONFIDENCE = { type: "string", enum: ["high", "medium", "low"] } as const;
const TEXTS = { type: "array", items: { type: "string" } } as const;
const GLOSSARY = {
  type: "array",
  items: {
    type: "object",
    additionalProperties: false,
    properties: {
      term: { type: "string" },
      meanings: TEXTS,
      alsoCalled: TEXTS,
      fields: TEXTS,
    },
    required: ["term", "meanings", "alsoCalled", "fields"],
  },
} as const;

const EVENTS = {
  type: "object",
  additionalProperties: false,
  properties: { entity: { type: "string" }, event: { type: "string" } },
  required: ["entity"],
} as const;

const GENERIC_CAVEAT: Record<"medium" | "low", string> = {
  medium: "This measure isn't fully verified yet; say the number is provisional.",
  low: "This measure needs review; say the number may be wrong.",
};

type Json = Record<string, unknown>;
type Tool = Awaited<ReturnType<MCPToolExecutor["listTools"]>>["tools"][number];

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Adds the fields this module writes to the success branch of Core's output schema. */
function withNotesSchema(tool: Tool): Tool {
  const schema = tool.outputSchema as Json | undefined;
  const branches = schema?.oneOf;
  if (!Array.isArray(branches)) return tool;
  const oneOf = branches.map((branch) => {
    const properties = isObject(branch) ? branch.properties : undefined;
    const measures = isObject(properties) ? properties.measures : undefined;
    const items = isObject(measures) ? measures.items : undefined;
    if (!isObject(properties) || !isObject(measures) || !isObject(items)) return branch;
    return {
      ...branch,
      properties: {
        ...properties,
        measures: {
          ...measures,
          items: {
            ...items,
            properties: {
              ...(items.properties as Json),
              confidence: CONFIDENCE,
              caveats: TEXTS,
            },
          },
        },
        glossary: GLOSSARY,
        timeKeys: TEXTS,
        events: EVENTS,
      },
    };
  });
  return { ...tool, outputSchema: { ...schema, oneOf } as unknown as Tool["outputSchema"] };
}

function caveatText(caveat: ReturnType<typeof ledgerContext>[number]["caveats"][number]) {
  if (typeof caveat === "string") return caveat;
  const impact = caveat.impact.trim();
  return impact ? `${caveat.claim} (${impact})` : caveat.claim;
}

/** A dataset's declared filters: `filters` in contract 2, `allowedFilters` in contract 3. */
function declaredFilters(dataset: AnyDataset): readonly ProtocolDatasetFilter[] {
  const record = dataset as { filters?: unknown; allowedFilters?: unknown };
  const list = Array.isArray(record.allowedFilters) ? record.allowedFilters : record.filters;
  return Array.isArray(list) ? (list as ProtocolDatasetFilter[]) : [];
}

/**
 * A dimension's operators as Core's `effectiveFilters` gives them: those of
 * the declared filters on its field between them, else the default value
 * operators (no null checks, RFC 0023), narrowed here to the ones its type
 * can use. Null when it is neither filterable nor exposed by a declared filter.
 */
function operatorsOf(
  dataset: AnyDataset,
  dimension: { readonly name: unknown; readonly type: string; readonly filterable: boolean },
): readonly string[] | null {
  const name = String(dimension.name);
  const declared = declaredFilters(dataset).filter((filter) => String(filter.field) === name);
  if (declared.length > 0 && declared.every((filter) => Array.isArray(filter.operators))) {
    return [...new Set(declared.flatMap((filter) => filter.operators))];
  }
  if (!dimension.filterable && declared.length === 0) return null;
  return defaultFilterOperators(dimension.type);
}

/**
 * Every field this caller can filter on, in Core's `filters` list.
 *
 * Core's catalog lists only declared filters there, so a dataset that relies on
 * its dimensions being filterable "with their type's operators" showed none,
 * and an agent guessed (`equals`) and got a generic refusal. Each visible
 * filterable dimension, and each visible relationship field (`user.role`), is
 * added with the operators the data plane accepts for it. Null checks are
 * opt-in per declared filter, so an undeclared field lists value operators
 * only. Declared filters already listed are kept as Core wrote them.
 */
function withFilterOperators(schema: Json, contract: AnyContract, dataset: AnyDataset): Json {
  const listed = Array.isArray(schema.filters) ? schema.filters : [];
  const named = new Set(listed.flatMap((item) => (isObject(item) ? [String(item.name)] : [])));
  const added: Json[] = [];
  const add = (name: string, type: string, operators: readonly string[] | null) => {
    if (named.has(name) || !operators || operators.length === 0) return;
    named.add(name);
    added.push({ name, type, operators: [...operators] });
  };
  // Only the dimensions this caller was shown, with their declared types.
  for (const field of schema.dimensions as unknown[]) {
    if (!isObject(field) || field.filterable !== true) continue;
    const dimension = dataset.dimensions.find((item) => String(item.name) === String(field.name));
    if (dimension) add(String(dimension.name), dimension.type, operatorsOf(dataset, dimension));
  }
  for (const relationship of Array.isArray(schema.relationships) ? schema.relationships : []) {
    if (!isObject(relationship) || !Array.isArray(relationship.fields)) continue;
    const target = contract.datasets.find((item) => item.name === relationship.target);
    if (!target) continue;
    const prefix = `${String(relationship.name)}.`;
    for (const field of relationship.fields) {
      if (typeof field !== "string" || !field.startsWith(prefix)) continue;
      const name = field.slice(prefix.length);
      const dimension = target.dimensions.find((item) => String(item.name) === name);
      // As Core's relationship filter policy: a column dimension with a filter.
      if (!dimension || dimension.source.kind !== "column") continue;
      add(field, dimension.type, operatorsOf(target, dimension));
    }
  }
  return added.length === 0 ? schema : { ...schema, filters: [...listed, ...added] };
}

/**
 * The schema with the dataset's time keys, event declaration and filterable
 * fields, each named only when this caller can see the fields it names.
 */
export function annotateContractFeatures(schema: Json, contract: AnyContract): Json {
  const dataset = contract.datasets.find((item) => item.name === schema.name);
  if (!dataset || !Array.isArray(schema.dimensions)) return schema;
  const visible = new Set(
    schema.dimensions.flatMap((field) => (isObject(field) ? [String(field.name)] : [])),
  );
  // The default axis first, as `timeDimension` names it; alternates only beside it.
  const timeKeys = datasetTimeKeys(dataset)
    .map(String)
    .filter((key) => visible.has(key));
  const events =
    dataset.events && visible.has(String(dataset.events.entity))
      ? {
          entity: String(dataset.events.entity),
          ...(dataset.events.event && visible.has(String(dataset.events.event))
            ? { event: String(dataset.events.event) }
            : {}),
        }
      : undefined;
  return {
    ...withFilterOperators(schema, contract, dataset),
    ...(timeKeys.length > 1 && timeKeys[0] === String(dataset.timeField) ? { timeKeys } : {}),
    ...(events ? { events } : {}),
  };
}

/** The schema an agent reads, with each visible measure's caveats and the dataset's terms. */
export function annotateDatasetSchema(
  schema: Json,
  contract: AnyContract,
  notes: McpSchemaNotes,
  audience: McpSchemaNotesAudience,
): Json {
  const name = schema.name;
  const dataset = contract.datasets.find((item) => item.name === name);
  if (!dataset || !Array.isArray(schema.measures) || !Array.isArray(schema.dimensions)) {
    return schema;
  }
  const names = (fields: unknown[]) =>
    new Set(fields.flatMap((field) => (isObject(field) ? [field.name] : [])));
  const visibleMeasures = names(schema.measures);
  const visibleDimensions = names(schema.dimensions);

  const ledger = new Map(
    ledgerContext(notes.ledger, contract).map((entry) => [entry.measure, entry]),
  );
  const measures = schema.measures.map((measure) => {
    if (!isObject(measure)) return measure;
    const entry = ledger.get(`${dataset.name}.${String(measure.name)}`);
    if (!entry) return measure;
    const caveats =
      audience === "member"
        ? [...new Set(entry.caveats.map(caveatText))]
        : entry.confidence === "high"
          ? []
          : [GENERIC_CAVEAT[entry.confidence as "medium" | "low"]];
    return { ...measure, confidence: entry.confidence, ...(caveats.length ? { caveats } : {}) };
  });

  // Built from this caller's fields only, so a hidden field's name, synonyms
  // and description never reach the terms.
  const visible = {
    ...dataset,
    measures: dataset.measures.filter((field) => visibleMeasures.has(field.name)),
    dimensions: dataset.dimensions.filter((field) => visibleDimensions.has(field.name)),
  } as AnyDataset;
  const glossary = glossaryEntries(notes.profile, [visible])
    .filter((entry) => entry.fields.length > 0)
    .map((entry) => ({
      term: entry.term,
      meanings: entry.meanings,
      alsoCalled: entry.alsoCalled,
      fields: entry.fields.map((field) => field.name),
    }));

  return { ...schema, measures, ...(glossary.length ? { glossary } : {}) };
}

/**
 * Wraps a discovery executor so `get_dataset_schema` carries notes.
 *
 * `loadNotes` runs at most once per executor, which is once per request, and
 * only when a schema is asked for. If it fails the schema is served without
 * notes rather than refused: they qualify an answer, and the catalog itself
 * is still correct.
 */
export function withSchemaNotes(
  executor: MCPToolExecutor,
  options: {
    readonly contract: AnyContract;
    readonly audience: McpSchemaNotesAudience;
    readonly loadNotes: () => Promise<McpSchemaNotes>;
  },
): MCPToolExecutor {
  let notes: Promise<McpSchemaNotes | undefined> | undefined;
  const load = () =>
    (notes ??= options.loadNotes().catch((error: unknown) => {
      console.error("MCP schema notes unavailable.", {
        code: "HQ_CLOUD_MCP_SCHEMA_NOTES_UNAVAILABLE",
        ...(error instanceof Error ? { name: error.name, message: error.message } : {}),
      });
      return undefined;
    }));
  return {
    ...executor,
    listTools: async (signal) => {
      const manifest = await executor.listTools(signal);
      return {
        ...manifest,
        tools: manifest.tools.map((tool) =>
          tool.name === "get_dataset_schema" ? withNotesSchema(tool) : tool,
        ),
      };
    },
    listPrompts: (signal) => executor.listPrompts(signal),
    getPrompt: (name, args, signal) => executor.getPrompt(name, args, signal),
    // The output schema differs from the inner manifest's, so the hash must too.
    getManifestHash: () =>
      createHash("sha256").update(`schema-notes:v2:${executor.getManifestHash()}`).digest("hex"),
    async callTool(name, args, signal) {
      const result = await executor.callTool(name, args, signal);
      if (name !== "get_dataset_schema" || result.isError || !isObject(result.structuredContent)) {
        return result;
      }
      const featured = annotateContractFeatures(result.structuredContent, options.contract);
      const loaded = await load();
      const value = loaded
        ? annotateDatasetSchema(featured, options.contract, loaded, options.audience)
        : featured;
      return {
        ...result,
        content: [{ type: "text", text: JSON.stringify(value) }],
        structuredContent: value,
      };
    },
  };
}
