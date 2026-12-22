import { joinLabel } from "../contract/join-label";
import type Anthropic from "@anthropic-ai/sdk";
import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import { z } from "zod";
import { resolveFieldColumn, type DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import {
  joinProblem,
  type JoinCheck,
  type JoinCheckRequest,
} from "@hypequery/onboard-engine/join-check";
import { declaredValues } from "@hypequery/onboard-engine/join-sql";
import { SOURCE_PATTERN } from "@hypequery/onboard-engine/table-ref";
import { tableSourceOf } from "@hypequery/onboard-engine/table-source";
import {
  samplePatterns,
  sendColumnSamples,
  sensitiveName,
  type SamplePolicy,
} from "@hypequery/onboard-engine/sample-policy";

const name = {
  type: "string",
  description:
    "A dataset in the draft, or a table by its schema name (crm.accounts outside the default database).",
} as const;

/** check_join: bounded evidence for a join before it is added or refused. */
export const CHECK_JOIN_TOOL: Anthropic.Tool = {
  name: "check_join",
  description:
    "Measure a join on the data before you add or refuse it. Returns how many sampled keys of dataset.from are found in target.to, whether target.to is unique (and how many values repeat, and how many sampled rows would count more than once), and with split_by the match rate per value of a low-cardinality column: a column of this dataset (channel) or of a dataset it already reaches through a belongsTo (account.region). Counts and names only; no key values.",
  strict: true,
  input_schema: {
    type: "object",
    properties: {
      dataset: { ...name, description: "The dataset (or table) holding the key, e.g. orders." },
      from: { type: "string", description: "Its key: a column or column dimension." },
      target: { ...name, description: "The dataset (or table) joined to, e.g. customers." },
      to: { type: "string", description: "The target's key column or dimension." },
      split_by: {
        type: "string",
        description:
          "Optional: column, or relationship.column through an existing belongsTo, to split the match rate by.",
      },
    },
    required: ["dataset", "from", "target", "to"],
    additionalProperties: false,
  },
};

const identifier = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/);
/** A dataset, or a table by its schema name (`orders`, or `crm.accounts` in another database). */
const datasetOrTable = z.string().regex(SOURCE_PATTERN);
export const checkJoinInput = z
  .object({
    dataset: datasetOrTable,
    from: identifier,
    target: datasetOrTable,
    to: identifier,
    split_by: z
      .string()
      .regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}(?:\.[A-Za-z_][A-Za-z0-9_]{0,127})?$/)
      .optional(),
  })
  .strict();
export type CheckJoinInput = z.infer<typeof checkJoinInput>;

/** SQL-sourced datasets read no table, so their joins can't be measured yet. */
const sqlSourced = (dataset: string) =>
  `${dataset} reads a SQL source, so its joins can't be checked yet.`;

/** A dataset name reads its source and maps dimensions to columns; otherwise a table name. */
function side(
  contract: ProtocolDeploymentContractAnyVersion,
  schema: DiscoveredSchema,
  dataset: string,
  field: string,
) {
  const found = contract.datasets.find((item) => item.name === dataset);
  if (found) {
    const table = tableSourceOf(found);
    if (!table) return sqlSourced(dataset);
    const column = resolveFieldColumn(found, field);
    return column ? { table, column, dataset: found } : null;
  }
  return schema.tables.some((table) => table.name === dataset && table.supported)
    ? { table: dataset, column: field, dataset: undefined }
    : null;
}

/** The model's dataset terms as a bounded request, or why it can't be checked. */
export function joinCheckRequest(
  input: CheckJoinInput,
  contract: ProtocolDeploymentContractAnyVersion,
  schema: DiscoveredSchema,
): JoinCheckRequest | string {
  const child = side(contract, schema, input.dataset, input.from),
    parent = side(contract, schema, input.target, input.to);
  if (typeof child === "string") return child;
  if (typeof parent === "string") return parent;
  if (!child) return `No dataset or table "${input.dataset}" with a column key "${input.from}".`;
  if (!parent) return `No dataset or table "${input.target}" with a column key "${input.to}".`;
  const request: JoinCheckRequest = {
    child: { table: child.table, column: child.column },
    parent: { table: parent.table, column: parent.column },
  };
  if (!input.split_by) return request;
  const [first, second] = input.split_by.split(".") as [string, string | undefined];
  if (second === undefined) {
    const column = child.dataset ? resolveFieldColumn(child.dataset, first) : first;
    return column
      ? { ...request, split: { table: child.table, column } }
      : `"${first}" isn't a column.`;
  }
  const relationship = child.dataset?.relationships.find(
    (item) => item.name === first && (item.kind === "belongsTo" || item.kind === "hasOne"),
  );
  const via = relationship && contract.datasets.find((item) => item.name === relationship.target);
  const childColumn =
    relationship && child.dataset && resolveFieldColumn(child.dataset, relationship.from);
  const parentColumn = relationship && via && resolveFieldColumn(via, relationship.to);
  const column = via && resolveFieldColumn(via, second);
  if (!via || !childColumn || !parentColumn || !column)
    return `"${first}" isn't a many-to-one relationship of ${input.dataset} with a column "${second}".`;
  const viaTable = tableSourceOf(via);
  if (!viaTable) return sqlSourced(String(via.name));
  return {
    ...request,
    split: { table: viaTable, column, via: { childColumn, parentColumn } },
  };
}

const share = (value: number | undefined) =>
  value === undefined ? undefined : Math.round(value * 1000) / 1000;

/**
 * What the model sees: counts, names and the verdict. Split values are sent
 * only when the column's type declares them (an enum or a flag) or the
 * project's sample policy lets that column's values reach the assistant.
 */
export function joinCheckForModel(
  check: JoinCheck,
  schema: DiscoveredSchema,
  policy?: SamplePolicy,
) {
  const split = check.split;
  const column = split
    ? schema.tables
        .find((table) => table.name === split.table)
        ?.columns.find((item) => item.name === split.column)
    : undefined;
  const valuesAllowed =
    column !== undefined &&
    (declaredValues(column) ||
      (policy !== undefined &&
        sendColumnSamples(
          policy,
          split!.table,
          split!.column,
          sensitiveName(column.name) || Boolean(column.stats?.patterns?.length),
        ) &&
        split!.groups.every((group) => !group.value || !samplePatterns(group.value).length)));
  const problem = joinProblem(check);
  return {
    join: joinLabel(check),
    measured: check.status === "measured",
    evidence: check.reason,
    ...(check.status === "measured"
      ? {
          sampledChildRows: check.childRows,
          sampledChildKeys: check.childKeys,
          containment: share(check.containment),
          parentRows: check.parentRows,
          parentKeys: check.parentKeys,
          parentKeyUnique: check.unique,
          repeatedParentKeys: check.repeatedKeys,
          sampledRowsCountedMoreThanOnce: check.fanOutRows,
        }
      : {}),
    ...(split
      ? {
          split: {
            by: `${split.table}.${split.column}`,
            matchDependsOnIt: split.conditional,
            tooManyValues: split.truncated,
            groups: split.groups.map((group, index) => ({
              value: valuesAllowed ? group.value : `value ${index + 1}`,
              rows: group.childRows,
              matchedRows: group.matchedRows,
            })),
          },
        }
      : {}),
    manyToOne: problem
      ? `Not safe to add as belongsTo/hasOne without asking: ${problem}`
      : "The evidence allows a belongsTo/hasOne: the target key is unique and most keys match. Unless the user already kept this join, ask with ask_user before adding it, with this evidence in the question.",
  };
}
