import { clickHouseSettingsForReadonlyLevel, DEFAULT_QUERY_LIMITS } from "./query-limits";
import type { ClickHouseAccessProfile } from "./access-profile";
import { allowedDatabases, type ClickHouseTarget } from "./connection-input";
import type { ClickHouseQuery } from "./clickhouse-query";

export type ConnectionCapability = {
  id: "tables" | "columns" | "parts" | "database" | "query-log";
  target: string;
  status: "available" | "missing" | "unknown" | "not-requested";
  disabledChecks: string[];
  fix: string;
};

/** Backslash and backtick both need escaping in ClickHouse quoted identifiers. */
export function quoteClickHouseIdentifier(value: string) {
  return `\`${value.replace(/\\/g, "\\\\").replace(/`/g, "\\`")}\``;
}

/**
 * ClickHouse rejects a FORMAT clause on CHECK GRANT, so none is added; the HTTP
 * interface's default TabSeparated output returns a bare 1 or 0.
 */
export function checkGrantSql(target: string) {
  return `CHECK GRANT SELECT ON ${target}`;
}

/** Checks privileges only: no table contents or historical queries are read. */
export async function checkConnectionCapabilities<C extends ClickHouseTarget>(
  input: C,
  queryClickHouse: ClickHouseQuery<C>,
  profile: ClickHouseAccessProfile,
  { includeQueryLog = false } = {},
): Promise<ConnectionCapability[]> {
  // One SELECT grant per allowed database (decision 0018); none before one is chosen.
  const databases = input.database ? allowedDatabases(input) : [];
  const targets: Array<Pick<ConnectionCapability, "id" | "target" | "disabledChecks">> = [
    {
      id: "tables",
      target: "system.tables",
      disabledChecks: ["Table discovery and engine checks"],
    },
    {
      id: "columns",
      target: "system.columns",
      disabledChecks: ["Column discovery and type checks"],
    },
    {
      id: "parts",
      target: "system.parts",
      disabledChecks: ["Last-write metadata and partition coverage checks"],
    },
    ...databases.map((database) => ({
      id: "database" as const,
      target: `${quoteClickHouseIdentifier(database)}.*`,
      disabledChecks: [
        `Database-wide profiling, grain and measure verification${databases.length > 1 ? ` in ${database}` : ""} (table-specific grants may still allow selected tables)`,
      ],
    })),
    {
      id: "query-log",
      target: "system.query_log",
      disabledChecks: ["Optional query-history join and filter hints (not enabled by this test)"],
    },
  ];
  const deadlineMs = Date.now() + 8_000;
  return Promise.all(
    targets.map(async (target) => {
      const fix = `GRANT SELECT ON ${target.target} TO ${quoteClickHouseIdentifier(input.username)};`;
      if (target.id === "query-log" && !includeQueryLog)
        return { ...target, fix, status: "not-requested" as const };
      try {
        const body = await queryClickHouse(input, checkGrantSql(target.target), {
          maxBytes: 128,
          timeoutMs: 8_000,
          deadlineMs,
          settings: clickHouseSettingsForReadonlyLevel(profile.readonly, DEFAULT_QUERY_LIMITS),
        });
        const status =
          body.trim() === "1" ? "available" : body.trim() === "0" ? "missing" : "unknown";
        return { ...target, fix, status };
      } catch {
        // Older servers may not support CHECK GRANT; network errors are not proof of a missing grant.
        return { ...target, fix, status: "unknown" as const };
      }
    }),
  );
}
