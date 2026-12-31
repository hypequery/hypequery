import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/db";
import { deploymentDrafts, semanticDrafts } from "@/db/schema";
import { readProjectTables } from "@/lib/customer-access/project-tables-store";
import { EMPTY_CONTRACT } from "@/lib/semantic-draft/contract/draft-contract";
import { purgeIsolationRows, seedOrganisation, type SeededOrganisation } from "./fixtures";

let acme: SeededOrganisation;

const table = (name: string, columns: string[]) => ({
  name,
  comment: "not returned",
  columns: columns.map((column) => ({ name: column, type: "String", supported: true })),
});

async function scan(projectId: string, tables: unknown[], updatedAt: Date) {
  const id = randomUUID();
  await db.insert(deploymentDrafts).values({
    id,
    projectId,
    name: `Draft ${id}`,
    source: "chat",
    createdByUserId: acme.ownerId,
  });
  await db.insert(semanticDrafts).values({
    deploymentDraftId: id,
    projectId,
    contract: EMPTY_CONTRACT,
    schema: { tables } as never,
    createdByUserId: acme.ownerId,
    updatedAt,
  });
}

beforeAll(async () => {
  await purgeIsolationRows();
  acme = await seedOrganisation("acme");
});

afterAll(async () => {
  await purgeIsolationRows();
});

describe("a project's scanned tables (real Postgres)", () => {
  it("reads names from the newest draft of that project only", async () => {
    expect(await readProjectTables(acme.staging.id)).toBeNull();
    await scan(acme.staging.id, [table("old", ["id"])], new Date("2026-01-01"));
    await scan(
      acme.staging.id,
      [table("events", ["device", "tenant_id"]), table("empty", [])],
      new Date("2026-02-01"),
    );
    expect(await readProjectTables(acme.staging.id)).toEqual({
      tables: [
        { name: "events", columns: [{ name: "device" }, { name: "tenant_id" }] },
        { name: "empty", columns: [] },
      ],
    });
    expect(await readProjectTables(acme.production.id)).toBeNull();
  });
});
