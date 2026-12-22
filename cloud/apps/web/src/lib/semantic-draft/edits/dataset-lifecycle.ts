import { upgradeContract2To3, type AnyContract, type DraftContract } from "@/lib/contracts";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import { tableNameOf } from "@hypequery/onboard-engine/table-ref";
import { buildDataset, replaceDataset } from "../tools/dataset-tool-edits";
import { suggestDatasetFields } from "../contract/field-suggestions";
import type { ToolInput } from "../tools/tool-inputs";

const SAFE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MAX_STARTER_MEASURES = 5;
const MAX_STARTER_DIMENSIONS = 8;

const title = (name: string) => name.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

/** A dataset name for `table`: its own name as an identifier, numbered if another dataset has it. */
export function suggestDatasetName(table: string, taken: readonly string[]) {
  const base =
    tableNameOf(table)
      .replace(/[^A-Za-z0-9_]/g, "_")
      .replace(/^(\d)/, "_$1") || "dataset";
  let name = base;
  for (let suffix = 2; taken.includes(name); suffix++) name = `${base}_${suffix}`;
  return name;
}

/**
 * The draft with a new dataset reading `table`, started with a row count and the
 * measures and dimensions the table's column types suggest. It gets the same defaults
 * the assistant gives a new dataset (authenticated, no tenant, default limits); the member
 * then refines it like any other. A string says why it can't be added.
 */
export function addDataset(
  current: AnyContract,
  schema: DiscoveredSchema,
  table: string,
  name: string,
): DraftContract | string {
  // Edited in the contract 3 shape drafts use, as the assistant's tools do.
  const contract = upgradeContract2To3(current);
  if (!SAFE.test(name)) return "Use letters, numbers and underscores, starting with a letter.";
  if (contract.datasets.some((dataset) => dataset.name === name))
    return `A dataset called ${name} already exists.`;
  const source = schema.tables.find((item) => item.name === table && item.supported);
  if (!source) return `"${table}" is not a table hypequery can model.`;
  const columns = source.columns.filter((column) => column.supported);
  const description = `Rows from ${tableNameOf(table)}.`;

  const empty = buildDataset(
    {
      name,
      table,
      description,
      dimensions: [],
      measures: [],
      filters: [],
    } as unknown as ToolInput<"upsert_dataset">,
    schema,
    undefined,
  );
  if (typeof empty === "string") return empty;

  const suggestions = suggestDatasetFields(empty, columns, [], []);
  const dimensions = suggestions
    .flatMap((item) => (item.kind === "dimension" ? [item] : []))
    .slice(0, MAX_STARTER_DIMENSIONS);
  const measures = suggestions
    .flatMap((item) => (item.kind === "measure" ? [item] : []))
    .slice(0, MAX_STARTER_MEASURES);
  const first = columns[0]?.name;
  const time = dimensions.find((item) => item.edit.type === "timestamp");
  const taken = new Set([...dimensions, ...measures].map((item) => item.edit.name));
  const rowCount = taken.has("row_count") ? "rows_total" : "row_count";

  const dataset = buildDataset(
    {
      name,
      table,
      description,
      ...(time ? { time_dimension: time.edit.name } : {}),
      dimensions: dimensions.map(({ edit }) => ({
        name: edit.name,
        column: edit.field,
        label: edit.label,
        description: edit.label,
        filterable: edit.filterable,
        groupable: edit.groupable,
      })),
      measures: [
        ...(first
          ? [
              {
                name: rowCount,
                aggregation: "count",
                column: first,
                label: "Row count",
                description: `Number of rows in ${tableNameOf(table)}.`,
                synonyms: [],
              },
            ]
          : []),
        ...measures.map(({ edit }) => ({
          name: edit.name,
          aggregation: edit.type,
          column: edit.field,
          label: edit.label || title(edit.name),
          description: edit.label || title(edit.name),
          synonyms: [],
        })),
      ],
      filters: [],
    } as unknown as ToolInput<"upsert_dataset">,
    schema,
    undefined,
  );
  if (typeof dataset === "string") return dataset;
  return replaceDataset(contract, name, dataset);
}

/** The draft without `name`; refused while another dataset joins to it. */
export function removeDataset(current: AnyContract, name: string): DraftContract | string {
  const contract = upgradeContract2To3(current);
  const joined = contract.datasets.filter(
    (dataset) =>
      dataset.name !== name &&
      dataset.relationships.some((relationship) => relationship.target === name),
  );
  if (joined.length)
    return `Cannot remove ${name}: ${joined.map((dataset) => dataset.name).join(", ")} join${joined.length === 1 ? "s" : ""} to it. Remove those relationships first.`;
  return replaceDataset(contract, name, null);
}
