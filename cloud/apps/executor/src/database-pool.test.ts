import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { survivePoolErrors } from "./database-pool.js";

describe("the executor's database pool", () => {
  it("logs an idle connection's error instead of crashing the process", () => {
    const pool = new EventEmitter();
    // Without a listener, Node throws an unhandled 'error' event: the crash this prevents.
    expect(() => pool.emit("error", new Error("read EADDRNOTAVAIL"))).toThrow("EADDRNOTAVAIL");
    const log = vi.fn();
    survivePoolErrors(pool as never, log);
    const dropped = Object.assign(new Error("read EADDRNOTAVAIL"), { code: "EADDRNOTAVAIL" });
    expect(() => pool.emit("error", dropped)).not.toThrow();
    expect(log).toHaveBeenCalledWith("warn", "Executor database connection dropped while idle.", {
      event: "executor_database_idle_error",
      code: "EADDRNOTAVAIL",
      message: "read EADDRNOTAVAIL",
    });
  });
});
