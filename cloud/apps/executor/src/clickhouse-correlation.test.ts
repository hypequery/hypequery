import { describe, expect, it, vi } from "vitest";
import { compiled, createQueryBuilder, param, type DatabaseAdapter } from "@hypequery/clickhouse";
import {
  correlateClickHouseQueries,
  withClickHouseQueryCorrelation,
} from "./clickhouse-correlation.js";

const REQUEST_ID = "req_1";
const statement = compiled`SELECT id FROM events WHERE account_id = ${param("UInt64", 42)}`;

function adapterWithCompiledMethods() {
  return {
    name: "test",
    query: vi.fn(async () => []),
    queryCompiled: vi.fn(async () => [{ id: 1 }]),
    streamCompiled: vi.fn(async () => new ReadableStream()),
    streamArrowCompiled: vi.fn(async () => new ReadableStream<Uint8Array>()),
  };
}

describe("compiled statements through the correlated adapter", () => {
  it("keeps values out of the SQL, with the invocation's query id and time limit", async () => {
    const adapter = adapterWithCompiledMethods();
    const db = createQueryBuilder({
      adapter: correlateClickHouseQueries(adapter as unknown as DatabaseAdapter, {
        acceptsSettings: true,
      }),
    });

    await withClickHouseQueryCorrelation(
      REQUEST_ID,
      async () => {
        expect(await db.query(statement)).toEqual([{ id: 1 }]);
        await db.stream(statement);
        await db.streamArrow(statement);
      },
      { maxExecutionSeconds: 115 },
    );

    const sent = [adapter.queryCompiled, adapter.streamCompiled, adapter.streamArrowCompiled];
    sent.forEach((method, index) => {
      expect(method).toHaveBeenCalledExactlyOnceWith(
        statement,
        expect.objectContaining({
          queryId: `${REQUEST_ID}:${index + 1}`,
          clickhouseSettings: { max_execution_time: 115 },
        }),
      );
    });
    expect(adapter.query).not.toHaveBeenCalled();
  });

  it("retries a compiled query that never reached ClickHouse", async () => {
    const adapter = adapterWithCompiledMethods();
    adapter.queryCompiled.mockRejectedValueOnce(
      Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }),
    );
    const wrapped = correlateClickHouseQueries(adapter as unknown as DatabaseAdapter);
    await expect(wrapped.queryCompiled!(statement)).resolves.toEqual([{ id: 1 }]);
    expect(adapter.queryCompiled).toHaveBeenCalledTimes(2);
  });

  it("offers no compiled method the adapter lacks", () => {
    const wrapped = correlateClickHouseQueries({ name: "test", query: vi.fn() });
    expect(wrapped).not.toHaveProperty("queryCompiled");
    expect(wrapped).not.toHaveProperty("streamCompiled");
    expect(wrapped).not.toHaveProperty("streamArrowCompiled");
  });
});
