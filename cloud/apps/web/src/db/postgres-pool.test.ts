import { describe, expect, it, vi } from "vitest";

import {
  DATABASE_CONNECTION_TIMEOUT_MS,
  DEFAULT_DATABASE_POOL_MAX,
  postgresPoolConfig,
  survivePoolErrors,
} from "./postgres-pool";

const URL = "postgresql://hypequery:secret@postgres:5432/hypequery";

describe("postgresPoolConfig", () => {
  it("bounds the wait for a connection and names the application", () => {
    expect(postgresPoolConfig(URL, {})).toEqual({
      connectionString: URL,
      application_name: "hypequery-web",
      max: DEFAULT_DATABASE_POOL_MAX,
      connectionTimeoutMillis: DATABASE_CONNECTION_TIMEOUT_MS,
    });
  });

  it("takes the pool size from DATABASE_POOL_MAX", () => {
    expect(postgresPoolConfig(URL, { DATABASE_POOL_MAX: " 40 " }).max).toBe(40);
  });

  it.each(["0", "-1", "1.5", "many", "1001"])("refuses DATABASE_POOL_MAX=%s", (value) => {
    expect(() => postgresPoolConfig(URL, { DATABASE_POOL_MAX: value })).toThrow(
      "DATABASE_POOL_MAX must be a whole number from 1 to 1000.",
    );
  });
});

describe("survivePoolErrors", () => {
  it("logs a dropped idle connection instead of leaving the event unhandled", () => {
    const listeners: Array<(error: Error) => void> = [];
    const warn = vi.fn();
    survivePoolErrors(
      {
        on(event: string, listener: (error: Error) => void) {
          if (event === "error") listeners.push(listener);
          return this as never;
        },
      } as never,
      warn,
    );

    listeners[0]!(Object.assign(new Error("terminating connection"), { code: "57P01" }));

    expect(warn).toHaveBeenCalledWith("Database connection dropped while idle.", {
      event: "web_database_idle_error",
      code: "57P01",
      message: "terminating connection",
    });
  });
});
