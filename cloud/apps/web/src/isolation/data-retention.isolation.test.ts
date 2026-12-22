import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * The data-retention sweep against a real, migrated Postgres. It
 * removes what is expired, past its period or orphaned, and nothing a live
 * organisation, project or draft still owns.
 */

import { db } from "@/db";
import {
  auditEvents,
  clickHouseConnections,
  connectionLinks,
  deploymentBundles,
  deploymentDrafts,
  deploymentReleases,
  encryptedSecrets,
  mcpSessions,
  onboardingEntries,
  organization,
  projects,
  usageMeterEvents,
} from "@/db/schema";
import { enforceRetention } from "../../scripts/cleanup-retention.mjs";
import { purgeIsolationRows, seedOrganisation, type SeededOrganisation } from "./fixtures";

const DAY = 24 * 60 * 60 * 1_000;
const ago = (days: number) => new Date(Date.now() - days * DAY);

let acme: SeededOrganisation;
let globex: SeededOrganisation;
let initech: SeededOrganisation;

async function sweep() {
  const client = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
  try {
    return await enforceRetention(client);
  } finally {
    await client.end();
  }
}

async function seedDraft(org: SeededOrganisation, projectId: string, name: string) {
  const id = randomUUID();
  await db.insert(deploymentDrafts).values({
    id,
    projectId,
    name,
    source: "chat",
    createdByUserId: org.ownerId,
  });
  return id;
}

const entry = (projectId: string, draftId: string, id: string) => ({
  projectId,
  draftId,
  id,
  entry: { id, logicalKey: `finding:${id}` } as never,
});

beforeAll(async () => {
  await purgeIsolationRows();
  acme = await seedOrganisation("acme");
  globex = await seedOrganisation("globex");
  initech = await seedOrganisation("initech");
});

afterAll(async () => {
  await purgeIsolationRows();
});

describe("data retention sweep (real Postgres)", () => {
  it("removes expired sessions and links, never live ones or another project's", async () => {
    const session = (projectId: string, expiresAt: Date) => ({
      id: randomUUID(),
      projectId,
      actorKind: "credential",
      actorId: "cred",
      expiresAt,
    });
    const expired = session(acme.production.id, ago(1));
    const live = [session(acme.production.id, ago(-1)), session(globex.production.id, ago(-1))];
    await db.insert(mcpSessions).values([expired, ...live]);
    const link = (org: SeededOrganisation, expiresAt: Date) => ({
      tokenHash: randomUUID(),
      organizationId: org.organizationId,
      projectId: org.production.id,
      userId: org.ownerId,
      expiresAt,
    });
    const expiredLink = link(acme, ago(1));
    const liveLink = link(globex, ago(-1));
    await db.insert(connectionLinks).values([expiredLink, liveLink]);

    await sweep();

    const sessions = await db
      .select({ id: mcpSessions.id })
      .from(mcpSessions)
      .where(inArray(mcpSessions.id, [expired.id, ...live.map((row) => row.id)]));
    expect(sessions.map((row) => row.id).sort()).toEqual(live.map((row) => row.id).sort());
    const links = await db
      .select({ tokenHash: connectionLinks.tokenHash })
      .from(connectionLinks)
      .where(inArray(connectionLinks.tokenHash, [expiredLink.tokenHash, liveLink.tokenHash]));
    expect(links).toEqual([{ tokenHash: liveLink.tokenHash }]);
  });

  it("removes a deleted draft's onboarding evidence and keeps every live draft's", async () => {
    const deleted = await seedDraft(acme, acme.production.id, "deleted");
    const kept = await seedDraft(acme, acme.production.id, "kept");
    const sibling = await seedDraft(acme, acme.staging.id, "kept");
    const other = await seedDraft(globex, globex.production.id, "kept");
    await db
      .insert(onboardingEntries)
      .values([
        entry(acme.production.id, deleted, "e1"),
        entry(acme.production.id, kept, "e2"),
        entry(acme.staging.id, sibling, "e3"),
        entry(globex.production.id, other, "e4"),
      ]);
    await db.delete(deploymentDrafts).where(eq(deploymentDrafts.id, deleted));

    const result = await sweep();

    expect(result.orphanedOnboardingEntries).toBeGreaterThanOrEqual(1);
    const left = await db
      .select({ draftId: onboardingEntries.draftId })
      .from(onboardingEntries)
      .where(inArray(onboardingEntries.draftId, [deleted, kept, sibling, other]));
    expect(left.map((row) => row.draftId).sort()).toEqual([kept, sibling, other].sort());
  });

  it("removes usage and audit history past thirteen months, for every organisation alike", async () => {
    const usage = (org: SeededOrganisation, completedAt: Date) => ({
      requestId: randomUUID(),
      traceId: randomUUID(),
      organizationId: org.organizationId,
      projectId: org.production.id,
      transport: "rest" as const,
      completedAt,
    });
    const old = usage(acme, ago(401));
    const recent = [usage(acme, ago(399)), usage(globex, ago(1))];
    await db.insert(usageMeterEvents).values([old, ...recent]);
    const audit = (org: SeededOrganisation, createdAt: Date) => ({
      id: randomUUID(),
      organizationId: org.organizationId,
      actorType: "system" as const,
      action: "release.published" as const,
      targetType: "release",
      createdAt,
    });
    const oldAudit = audit(globex, ago(401));
    const recentAudit = audit(acme, ago(30));
    await db.insert(auditEvents).values([oldAudit, recentAudit]);

    await sweep();

    const ids = [old, ...recent].map((row) => row.requestId);
    const left = await db
      .select({ id: usageMeterEvents.requestId })
      .from(usageMeterEvents)
      .where(inArray(usageMeterEvents.requestId, ids));
    expect(left.map((row) => row.id).sort()).toEqual(recent.map((row) => row.requestId).sort());
    const audits = await db
      .select({ id: auditEvents.id })
      .from(auditEvents)
      .where(inArray(auditEvents.id, [oldAudit.id, recentAudit.id]));
    expect(audits).toEqual([{ id: recentAudit.id }]);
  });

  it("removes a deleted organisation's bundles, which nothing else cascades, and only those", async () => {
    const bundlesOf = async (org: SeededOrganisation) => {
      const ids = [org.production.id, org.staging.id, org.other.id];
      const rows = await db
        .select({ identity: deploymentReleases.bundleIdentity })
        .from(deploymentReleases)
        .where(inArray(deploymentReleases.projectId, ids));
      return rows.map((row) => row.identity);
    };
    const initechBundles = await bundlesOf(initech);
    const liveBundles = [...(await bundlesOf(acme)), ...(await bundlesOf(globex))];
    // Old enough for the sweep, so only references keep them.
    await db
      .update(deploymentBundles)
      .set({ createdAt: ago(2) })
      .where(inArray(deploymentBundles.identity, [...initechBundles, ...liveBundles]));

    // An Owner deletes the organisation: projects and their data cascade.
    await db.delete(organization).where(eq(organization.id, initech.organizationId));
    expect(
      await db.select().from(projects).where(eq(projects.organizationId, initech.organizationId)),
    ).toEqual([]);
    const stranded = await db
      .select({ identity: deploymentBundles.identity })
      .from(deploymentBundles)
      .where(inArray(deploymentBundles.identity, initechBundles));
    expect(stranded).toHaveLength(initechBundles.length);

    await sweep();

    const left = await db
      .select({ identity: deploymentBundles.identity })
      .from(deploymentBundles)
      .where(inArray(deploymentBundles.identity, [...initechBundles, ...liveBundles]));
    expect(left.map((row) => row.identity).sort()).toEqual([...liveBundles].sort());
  });

  it("removes the ClickHouse credential a deleted project leaves, and no other project's", async () => {
    const connect = async (org: SeededOrganisation, projectId: string) => {
      const id = `iso-retention-${randomUUID()}`;
      await db.insert(encryptedSecrets).values({
        id,
        organizationId: org.organizationId,
        purpose: "clickhouse-credentials",
        iv: "iv",
        ciphertext: "not-read",
        authTag: "tag",
        updatedAt: ago(2),
      });
      await db.insert(clickHouseConnections).values({
        projectId,
        host: "https://retention.example.com",
        database: "analytics",
        databases: ["analytics"],
        username: "reader",
        credentialsSecretId: id,
        verifiedAt: ago(2),
      });
      return id;
    };
    const deleted = await connect(acme, acme.other.id);
    const kept = [await connect(acme, acme.production.id), await connect(globex, globex.other.id)];

    // The project goes, its connection with it; the organisation's secret stays behind.
    await db.delete(projects).where(eq(projects.id, acme.other.id));
    expect(
      await db.select().from(encryptedSecrets).where(eq(encryptedSecrets.id, deleted)),
    ).toHaveLength(1);

    await sweep();

    const left = await db
      .select({ id: encryptedSecrets.id })
      .from(encryptedSecrets)
      .where(inArray(encryptedSecrets.id, [deleted, ...kept]));
    expect(left.map((row) => row.id).sort()).toEqual([...kept].sort());
  });
});
