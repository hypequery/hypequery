import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Removing a customer's tenant deletes what its end users left in
 * the app (threads, their messages, daily counters, analyses), and only that:
 * another tenant of the same project, the same tenant key in a sibling
 * project, and another organisation's tenant keep theirs.
 */

import { db } from "@/db";
import { embedAnalyses, embedMessageUsage, embedThreadMessages, embedThreads } from "@/db/schema";
import type { AnalysisDocument } from "@/lib/analyses/document";
import { createAnalysis } from "@/lib/analyses/store";
import { createEmbedTenant } from "@/lib/embed-access/store";
import { removeTenant } from "@/lib/customer-access/tenant-service";
import { appendTurn, createThread } from "@/lib/embed-chat/store";
import { reserveMessage } from "@/lib/embed-chat/usage-store";
import type { ThreadOwner } from "@/lib/embed-chat/thread-access";
import { purgeIsolationRows, seedOrganisation, type SeededOrganisation } from "./fixtures";

const DOCUMENT: AnalysisDocument = {
  version: 1,
  title: "Orders overview",
  tiles: [
    {
      id: "revenue",
      title: "Revenue",
      dataset: "orders",
      query: { measures: ["revenue"] },
      chart: { type: "kpi" },
    },
  ],
  filters: [],
};
const LIMITS = { messagesPerUserPerDay: 50, messagesPerTenantPerDay: 500 };

let acme: SeededOrganisation;
let globex: SeededOrganisation;

type Owner = ThreadOwner;

/** One end user's thread with a turn, a reserved message and an analysis. */
async function seedEndUser(organizationId: string, owner: Owner) {
  const thread = await createThread(owner, "Carriers");
  await appendTurn(owner, thread.id, 0, [
    { role: "user", content: [{ type: "text", text: "Which carriers?" }], fromEndUser: true },
  ]);
  expect(await reserveMessage(owner, organizationId, LIMITS)).toBeNull();
  await createAnalysis(owner, DOCUMENT, "user");
  return thread.id;
}

async function left(owner: Owner, threadId: string) {
  const scope = (table: typeof embedThreads | typeof embedAnalyses | typeof embedMessageUsage) =>
    and(eq(table.projectId, owner.projectId), eq(table.tenantKey, owner.tenantKey));
  return {
    threads: (await db.select().from(embedThreads).where(scope(embedThreads))).length,
    messages: (
      await db.select().from(embedThreadMessages).where(eq(embedThreadMessages.threadId, threadId))
    ).length,
    usage: (await db.select().from(embedMessageUsage).where(scope(embedMessageUsage))).length,
    analyses: (await db.select().from(embedAnalyses).where(scope(embedAnalyses))).length,
  };
}

beforeAll(async () => {
  await purgeIsolationRows();
  acme = await seedOrganisation("acme");
  globex = await seedOrganisation("globex");
});

afterAll(async () => {
  await purgeIsolationRows();
});

describe("tenant removal deletes the tenant's end-user data (real Postgres)", () => {
  it("removes only the removed tenant's threads, counters and analyses", async () => {
    const target = {
      projectId: acme.production.id,
      tenantKey: "northwind",
      subject: "alice",
      accessKey: "full",
    };
    const keep = [
      { org: acme, owner: { ...target, tenantKey: "contoso" } },
      { org: acme, owner: { ...target, projectId: acme.staging.id } },
      { org: globex, owner: { ...target, projectId: globex.production.id } },
    ];
    const targetThread = await seedEndUser(acme.organizationId, target);
    const kept = [];
    for (const { org, owner } of keep) {
      kept.push({ owner, thread: await seedEndUser(org.organizationId, owner) });
    }
    const tenant = await createEmbedTenant(acme.production.id, {
      tenantKey: "northwind",
      displayName: "Northwind",
      enabled: true,
    });
    await createEmbedTenant(acme.staging.id, {
      tenantKey: "northwind",
      displayName: "Northwind",
      enabled: true,
    });

    // Another project's tenant ID removes nothing here.
    expect(await removeTenant(acme.staging.id, tenant!.id, acme.ownerId)).toBe(false);
    expect(await left(target, targetThread)).toEqual({
      threads: 1,
      messages: 1,
      usage: 1,
      analyses: 1,
    });

    expect(await removeTenant(acme.production.id, tenant!.id, acme.ownerId)).toBe(true);
    expect(await left(target, targetThread)).toEqual({
      threads: 0,
      messages: 0,
      usage: 0,
      analyses: 0,
    });
    for (const { owner, thread } of kept) {
      expect(await left(owner, thread)).toEqual({ threads: 1, messages: 1, usage: 1, analyses: 1 });
    }
  });
});
