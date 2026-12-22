import { AsyncLocalStorage } from "node:async_hooks";

import { allowedDatabases } from "@hypequery/onboard-engine/connection-input";
import { databaseOf } from "@hypequery/onboard-engine/table-ref";
import { tableSourceOf } from "@hypequery/onboard-engine/table-source";
import type { ProtocolDatasetSource } from "@hypequery/protocol";

/**
 * Code intake's database check (decision 0018 §4). A dataset whose `source`
 * names a database outside the connection's `databases` list still deploys:
 * ClickHouse grants are the security boundary, and the list only scopes what
 * the app discovers and drafts from. The deploy response carries a warning so
 * the author knows the app can't help with that database.
 */
export type SourceDatabaseConnection = {
  readonly database: string;
  readonly databases?: readonly string[] | null;
};

function listOf(names: readonly string[]) {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/**
 * One readable warning per dataset whose source reads an unlisted database;
 * none without a connection. SQL-sourced datasets read no single table and
 * are not checked.
 */
export function sourceDatabaseWarnings(
  datasets: readonly { readonly name: string; readonly source: ProtocolDatasetSource }[],
  connection: SourceDatabaseConnection | null | undefined,
): string[] {
  if (!connection) return [];
  const allowed = allowedDatabases(connection);
  const warnings: string[] = [];
  for (const dataset of datasets) {
    const source = tableSourceOf(dataset);
    if (source === undefined) continue;
    const database = databaseOf(source, connection.database);
    if (allowed.includes(database)) continue;
    warnings.push(
      `Dataset ${dataset.name} reads ${source}, but the connection lists only ${listOf(allowed)}. ` +
        `hypequery can't discover or draft from ${database}; queries still run if the ClickHouse user can read it.`,
    );
  }
  return warnings;
}

/** Request-scoped warnings: the store fills them in, the operation handler adds them to the response. */
const intakeWarnings = new AsyncLocalStorage<string[]>();

export function withIntakeWarnings<T>(warnings: string[], callback: () => T) {
  return intakeWarnings.run(warnings, callback);
}

export function recordIntakeWarnings(warnings: readonly string[]) {
  intakeWarnings.getStore()?.push(...warnings);
}
