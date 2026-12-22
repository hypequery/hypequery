import { describe, expect, it } from "vitest";
import { CHECK_FINAL_MEMORY_BYTES, CHECK_MEMORY_BYTES, checkMemoryBytes } from "./check-memory";

describe("checkMemoryBytes", () => {
  it("gives a FINAL read more memory, since FINAL opens every part at once", () => {
    expect(checkMemoryBytes("SELECT `id` FROM `comment_topics` FINAL WHERE `deleted` = 0")).toBe(
      CHECK_FINAL_MEMORY_BYTES,
    );
    expect(
      checkMemoryBytes(
        "SELECT `id` FROM (SELECT `id` FROM `db`.`t` FINAL LIMIT 5000001) LIMIT 10000",
      ),
    ).toBe(CHECK_FINAL_MEMORY_BYTES);
  });

  it("keeps the usual cap for a plain read", () => {
    expect(checkMemoryBytes("SELECT count() FROM `comments`")).toBe(CHECK_MEMORY_BYTES);
  });

  it("isn't fooled by a column or table named final", () => {
    expect(checkMemoryBytes("SELECT `FINAL`, `final_amount` FROM `FINAL`")).toBe(
      CHECK_MEMORY_BYTES,
    );
    expect(checkMemoryBytes("SELECT `is_FINAL` FROM `t`")).toBe(CHECK_MEMORY_BYTES);
  });

  it("is 128 MiB, or 512 MiB for FINAL", () => {
    expect(CHECK_MEMORY_BYTES).toBe(128 * 1024 ** 2);
    expect(CHECK_FINAL_MEMORY_BYTES).toBe(512 * 1024 ** 2);
  });
});
