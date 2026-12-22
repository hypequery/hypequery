import type { CloudCompiledStatement } from "@hypequery-app/execution-contract";
import { clickhouse, formatDialect } from "sql-formatter";
import type { AnalysisTile, ChartDisplay } from "@/lib/analyses/document";
import type { ActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import type { MemberCompileOutcome } from "@/lib/gateway/member-compile";
import { runDashboardTile, type TileRunBody } from "./tile-endpoint";
import type { RuntimeQuery, TileRunQuery } from "./tile-runner";

/** One statement a tile ran, and what ran before it. */
export type TileSqlStatement = CloudCompiledStatement & {
  readonly preflight: readonly CloudCompiledStatement[];
};

export type TileSqlOutcome =
  | {
      readonly ok: true;
      readonly statements: readonly TileSqlStatement[];
      /** The tile itself failed; its statements still compiled, e.g. a column ClickHouse lacks. */
      readonly error?: string;
    }
  | { readonly ok: false; readonly status: number; readonly error: string };

/**
 * Laid out clause by clause in ClickHouse's dialect; only whitespace changes,
 * keywords and names keep their case. As planned when it doesn't parse.
 */
export function formatTileSql(sql: string): string {
  try {
    return formatDialect(sql, {
      dialect: clickhouse,
      tabWidth: 2,
      keywordCase: "preserve",
      paramTypes: { positional: true },
    });
  } catch {
    return sql;
  }
}

const formatted = (statement: CloudCompiledStatement): CloudCompiledStatement => ({
  sql: formatTileSql(statement.sql),
  parameters: statement.parameters,
});

/** Compiles one dataset query as the member; `compileMemberQuery` by default. */
export type TileCompileQuery = (
  dataset: string,
  query: RuntimeQuery,
  signal?: AbortSignal,
) => Promise<MemberCompileOutcome>;

/**
 * The SQL the executor runs for a tile as the grid would run it (the
 * view's filters and date range, the chart's budget). A tile can run more
 * than one query, a later one built from an earlier one's rows (the top
 * series, then those series over time), so the tile runs as it does in the
 * preview, uncached, and each query it sends is compiled beside it. Every
 * statement is the executor's own, in the order the tile sent them.
 */
export async function compileDashboardTile(input: {
  readonly tile: AnalysisTile;
  readonly display: ChartDisplay | undefined;
  readonly body: TileRunBody;
  readonly role: string;
  readonly active: ActiveDeploymentContract | undefined;
  readonly run: TileRunQuery;
  readonly compile: TileCompileQuery;
  readonly signal?: AbortSignal;
  /** Where the tile's run queues, with the member's previews (`admitted`). */
  readonly admit?: Parameters<typeof runDashboardTile>[0]["admit"];
}): Promise<TileSqlOutcome> {
  const compiled: Promise<MemberCompileOutcome>[] = [];
  const recording: TileRunQuery = (dataset, query, signal) => {
    // Held until the tile has run: settled here so a failure is never unhandled meanwhile.
    compiled.push(
      input.compile(dataset, query, signal).catch((): MemberCompileOutcome => ({
        ok: false,
        status: 502,
        message: "The SQL could not be compiled.",
      })),
    );
    return input.run(dataset, query, signal);
  };
  const outcome = await runDashboardTile({
    tile: input.tile,
    display: input.display,
    body: input.body,
    role: input.role,
    active: input.active,
    run: recording,
    ...(input.signal ? { signal: input.signal } : {}),
    ...(input.admit ? { admit: input.admit } : {}),
  });
  const results = await Promise.all(compiled);
  const seen = new Set<string>();
  const statements: TileSqlStatement[] = [];
  for (const result of results) {
    if (!result.ok) continue;
    const { sql, parameters, preflight } = result.compilation;
    // A comparison Core refused reruns the tile as saved: the same statement twice.
    const key = JSON.stringify([sql, parameters]);
    if (seen.has(key)) continue;
    seen.add(key);
    statements.push({ ...formatted({ sql, parameters }), preflight: preflight.map(formatted) });
  }
  if (statements.length > 0)
    return { ok: true, statements, ...(outcome.ok ? {} : { error: outcome.error }) };
  if (!outcome.ok) return { ok: false, status: outcome.status, error: outcome.error };
  const refused = results.find((result) => !result.ok);
  return refused && !refused.ok
    ? { ok: false, status: refused.status, error: refused.message }
    : { ok: true, statements: [] };
}
