/**
 * Memory caps for onboarding checks (join and measure checks; decision 0014).
 *
 * A check is capped at 128 MiB. A `FINAL` read gets more: ClickHouse merges
 * every part at once, and each open part holds its own read buffers, so the
 * memory it needs grows with the table's part count, not its rows. Measured
 * on ClickHouse Cloud (26.8): `SELECT count() FROM t FINAL` over 2.2 million
 * rows in 33 parts needed 192–256 MiB, at any block size, read buffer size or
 * thread count, while the same read without `FINAL` fit easily in 128 MiB.
 */
export const CHECK_MEMORY_BYTES = 128 * 1024 ** 2;
export const CHECK_FINAL_MEMORY_BYTES = 512 * 1024 ** 2;

// Identifiers are always backtick-quoted, so a bare keyword is the query's own FINAL.
const FINAL_READ = /(?<![\w`])FINAL(?![\w`])/;

/** The memory cap for one check query: more when it reads with `FINAL`. */
export function checkMemoryBytes(sql: string): number {
  return FINAL_READ.test(sql) ? CHECK_FINAL_MEMORY_BYTES : CHECK_MEMORY_BYTES;
}

/** "128 MiB" */
export const formatMemory = (bytes: number) => `${bytes / 1024 ** 2} MiB`;
