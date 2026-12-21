import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import {
  protocolTypeOf,
  resolveFieldColumn,
  type DiscoveredColumn,
  type DiscoveredTable,
} from "./introspection";
import { grainKeyColumns } from "./bounded-sample";
import { idLike, nameParts, sensitiveName } from "./sample-policy";
import type { ColumnRoleHint } from "./column-semantics-types";

// Person names and free text. Ids and plain `name`s are keys and labels, not personal data.
const PERSON_OR_TEXT_PARTS = new Set([
  "firstname",
  "lastname",
  "fullname",
  "displayname",
  "username",
  "surname",
  "comment",
  "comments",
  "note",
  "notes",
  "message",
  "body",
  "bio",
]);

const PERSON_NAME_QUALIFIERS = new Set([
  "first",
  "last",
  "full",
  "display",
  "user",
  "given",
  "family",
]);

export function privateColumn(column: DiscoveredColumn) {
  const parts = nameParts(column.name);
  return (
    sensitiveName(column.name) ||
    parts.some(
      (part, index) =>
        PERSON_OR_TEXT_PARTS.has(part) ||
        (part === "name" && PERSON_NAME_QUALIFIERS.has(parts[index - 1] ?? "")),
    ) ||
    Boolean(column.stats?.patterns?.length) ||
    /JSON|Array|Map|Tuple/i.test(column.type)
  );
}

export const unitRole = (name: string) => /(?:^|_)(currency|unit|timezone)(?:_|$)/i.test(name);

export const statusRole = (column: DiscoveredColumn) =>
  /(?:^|_)(status|state|stage|category|flag)(?:_|$)/i.test(column.name) ||
  /LowCardinality|Enum|Bool/.test(column.type) ||
  Boolean(column.stats && column.stats.distinct < 1000 && protocolTypeOf(column.type) === "string");

/** Heuristic scores are explicit metadata hints, never probabilities or measured business meanings. */
export function columnRoleHints(
  table: DiscoveredTable,
  contract: ProtocolDeploymentContractAnyVersion,
): ColumnRoleHint[] {
  const keys = grainKeyColumns(table);
  return table.columns.map((column) => {
    const candidates: ColumnRoleHint["candidates"] = [];
    const add = (role: string, score: number, evidence: string) =>
      candidates.push({ role, score, evidence });
    if (privateColumn(column))
      add(
        "sensitive-or-unstructured",
        1,
        "Name, type or existing sensitivity detection; dictionaries disabled.",
      );
    const engine = table.engineMetadata;
    for (const [name, role] of [
      [engine?.versionColumn, "version"],
      [engine?.deletedColumn, "deleted-flag"],
      [engine?.signColumn, "sign"],
    ] as const)
      if (name === column.name) add(role, 1, "Column is explicitly named by the engine metadata.");
    if (keys.includes(column.name))
      add(
        "candidate-key",
        0.8,
        "Sorting-key position is a clue; uniqueness and identity are not established here.",
      );
    if (
      contract.datasets.some(
        (dataset) =>
          dataset.source === table.name &&
          dataset.tenant.kind === "required" &&
          resolveFieldColumn(dataset, dataset.tenant.field) === column.name,
      )
    )
      add("tenant", 1, "Declared tenant field; isolation still requires independent checks.");
    const type = protocolTypeOf(column.type);
    if (type === "timestamp")
      add(
        /ingest|loaded|received|inserted/i.test(column.name)
          ? "possible-ingest-time"
          : "possible-event-time",
        0.7,
        "Timestamp type and name only; event/arrival semantics are not measured.",
      );
    if (unitRole(column.name))
      add(
        "currency-or-unit",
        0.8,
        "Column name suggests a unit, currency or timezone; values require review.",
      );
    if (statusRole(column))
      add(
        "category-or-status",
        0.7,
        "Type, bounded distinct estimate or name suggests a controlled category.",
      );
    // Keys and ids are numbers that identify rows; they are never amounts or quantities.
    if (type === "number" && !keys.includes(column.name) && !idLike(column.name)) {
      if (/ratio|rate|percent|average|avg/i.test(column.name))
        add(
          "possible-ratio",
          0.65,
          "Numeric type and name only; numerator and denominator are unknown.",
        );
      if (/balance|stock|snapshot|inventory/i.test(column.name))
        add(
          "possible-snapshot-level",
          0.65,
          "Name suggests a stock or snapshot; periodic semantics are unverified.",
        );
      add(
        /qty|quantity|count/i.test(column.name) ? "possible-quantity" : "possible-amount",
        /Decimal/.test(column.type) ? 0.6 : 0.4,
        "Numeric representation only; units and additivity are unverified.",
      );
    }
    candidates.sort((a, b) => b.score - a.score || a.role.localeCompare(b.role));
    return {
      table: table.name,
      column: column.name,
      candidates,
      ambiguous: candidates.length > 1 && candidates[0]!.score - candidates[1]!.score < 0.2,
      kind: "metadata-hint",
    };
  });
}
