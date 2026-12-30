import { createRequire } from "node:module";
import type { createPortableSemanticExecutor } from "@hypequery/datasets";

type QueryBuilder = Parameters<typeof createPortableSemanticExecutor>[0]["queryBuilder"];
type RecordedQuery = { sql: string; params: readonly unknown[] };

// The executor owns the ClickHouse dependency; only tests in this app need it.
const executorRequire = createRequire(
  new URL("../../../../executor/package.json", import.meta.url),
);
const { createQueryBuilder } = executorRequire("@hypequery/clickhouse") as {
  createQueryBuilder: (input: unknown) => QueryBuilder;
};

/** For tests: a real query builder that records each query and answers it with `rows`. */
export function recordingQueryBuilder(rows: Record<string, unknown>[]) {
  const queries: RecordedQuery[] = [];
  const queryBuilder = createQueryBuilder({
    adapter: {
      name: "recording",
      query: async (sql: string, params: readonly unknown[] = []) => {
        queries.push({ sql, params });
        return rows;
      },
    },
  });
  return { queryBuilder, queries };
}
