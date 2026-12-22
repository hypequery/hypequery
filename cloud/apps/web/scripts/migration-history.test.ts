import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

const folder = new URL("../drizzle/", import.meta.url);
const journal: { entries: { idx: number; when: number; tag: string }[] } = JSON.parse(
  readFileSync(new URL("meta/_journal.json", folder), "utf8"),
);

describe("Drizzle migration history", () => {
  it("has one ordered migration and a linked snapshot for every journal entry", () => {
    const migrations = readdirSync(folder).filter((filename) => filename.endsWith(".sql"));
    expect(migrations.sort()).toEqual(journal.entries.map((entry) => `${entry.tag}.sql`).sort());
    let previousId = "00000000-0000-0000-0000-000000000000";
    let previousTime = 0;
    const snapshotIds = new Set<string>();
    journal.entries.forEach((entry, index) => {
      expect(entry.idx).toBe(index);
      expect(entry.tag.slice(0, 4)).toBe(String(index).padStart(4, "0"));
      expect(entry.when).toBeGreaterThan(previousTime);
      const snapshot = JSON.parse(
        readFileSync(
          new URL(`meta/${String(index).padStart(4, "0")}_snapshot.json`, folder),
          "utf8",
        ),
      ) as { id: string; prevId: string };
      expect(snapshot.prevId).toBe(previousId);
      expect(snapshotIds.has(snapshot.id)).toBe(false);
      snapshotIds.add(snapshot.id);
      previousId = snapshot.id;
      previousTime = entry.when;
    });
  });
});
