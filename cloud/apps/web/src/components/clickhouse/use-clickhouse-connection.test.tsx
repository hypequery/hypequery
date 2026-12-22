// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useClickHouseConnection } from "./use-clickhouse-connection";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const values = {
  host: "https://example.clickhouse.cloud:8443",
  database: "",
  databases: [],
  username: "reader",
  password: "secret",
};

it("keeps a successful test, and the databases it listed, when the save fails", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/api/clickhouse/test")
        return Response.json({
          ok: true,
          databases: [
            { name: "analytics", tables: 4 },
            { name: "billing", tables: 2 },
          ],
          currentDatabase: "analytics",
        });
      if (init?.method === "POST")
        return Response.json({ error: "Could not store the connection." }, { status: 500 });
      return new Response(null, { status: 404 });
    }),
  );
  const onSaved = vi.fn();
  const { result } = renderHook(() => useClickHouseConnection({ onSaved }));
  await waitFor(() => expect(result.current.loadingExisting).toBe(false));
  act(() => {
    for (const [name, value] of Object.entries(values))
      result.current.form.setValue(name as keyof typeof values, value as never);
  });
  await act(() => result.current.testConnection(result.current.form.getValues()));
  expect(result.current.connected).toBe(true);
  await act(() => result.current.saveConnection(result.current.form.getValues()));

  expect(onSaved).not.toHaveBeenCalled();
  const connection = result.current.connection;
  expect(connection.status).toBe("success");
  if (connection.status !== "success") return;
  expect(connection.databases.map((database) => database.name)).toEqual(["analytics", "billing"]);
  expect(connection.saveError).toBe("Could not store the connection.");
  // Still connected: saving again needs no re-test.
  expect(result.current.connected).toBe(true);
});

it("drops a chosen database the server doesn't have, so the user can choose again", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      url === "/api/clickhouse/test"
        ? Response.json({
            ok: true,
            missingDatabase: "old",
            databases: [
              { name: "billing", tables: 2 },
              { name: "default", tables: 0 },
            ],
            currentDatabase: "default",
          })
        : new Response(null, { status: 404 }),
    ),
  );
  const { result } = renderHook(() => useClickHouseConnection({ onSaved: vi.fn() }));
  await waitFor(() => expect(result.current.loadingExisting).toBe(false));
  act(() => {
    for (const [name, value] of Object.entries({ ...values, database: "old", databases: ["old"] }))
      result.current.form.setValue(name as keyof typeof values, value as never);
  });
  await act(() => result.current.testConnection(result.current.form.getValues()));

  expect(result.current.connection).toMatchObject({ status: "success", missingDatabase: "old" });
  expect(result.current.selection).toEqual({ database: "billing", databases: ["billing"] });
  // The new choice's grants haven't been checked.
  expect(result.current.grantsCurrent).toBe(false);
});
