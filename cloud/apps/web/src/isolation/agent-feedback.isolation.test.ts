import { randomUUID } from "node:crypto";
import { eq, inArray, like, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/db";
import { agentFeedback, agentFeedbackCluster, projects } from "@/db/schema";
import { loadFeedbackDigest } from "@/lib/agent-feedback/digest";
import { clusterAgentFeedback } from "@/lib/agent-feedback/jobs";
import { withFeedbackTool } from "@/lib/mcp/feedback-tool";
import { recordAgentFeedback } from "@/lib/agent-feedback/store";
import type { McpPrincipalContext } from "@/lib/mcp/authorization";
import { createManagementToken } from "@/lib/management-tokens/store";
import { handleOperationRequest } from "@/lib/operations/http";
import { usageSubjectHash } from "@/lib/usage-metering/subject";
import { purgeIsolationRows, seedOrganisation, type SeededOrganisation } from "./fixtures";

/**
 * Agent feedback against a real, migrated Postgres. A customer's
 * report is stored bound to the project and tenant of the credential that
 * filed it, under a pseudonym, with secrets stripped; no argument can file
 * it for another tenant or project, and a member can't file into another
 * organisation's project. Reports are then clustered and reach the digest.
 */

let acme: SeededOrganisation;
let globex: SeededOrganisation;
/** A slug only Globex has: the seeded projects share slugs across organisations. */
let onlyInGlobex: string;

async function cleanup() {
  await db.execute(sql`DELETE FROM gateway_rate_bucket WHERE key LIKE 'feedback:%'`);
  await purgeIsolationRows();
  // Clusters span organisations, so they outlive the purged reports.
  await db.execute(sql`
    DELETE FROM agent_feedback_cluster c
    WHERE NOT EXISTS (SELECT 1 FROM agent_feedback f WHERE f.cluster_id = c.id)
  `);
}

beforeAll(async () => {
  await cleanup();
  acme = await seedOrganisation("feedback-acme");
  globex = await seedOrganisation("feedback-globex");
  onlyInGlobex = `globex-only-${randomUUID().slice(0, 6)}`;
  await db.insert(projects).values({
    id: randomUUID(),
    organizationId: globex.organizationId,
    slug: onlyInGlobex,
    protocolName: `iso-feedback-globex:${onlyInGlobex}`,
    name: onlyInGlobex,
  });
});

afterAll(cleanup);

function customer(projectId: string, tenantId: string, subject: string): McpPrincipalContext {
  return {
    principal: { subject, roles: [], scopes: [] },
    projectId,
    actor: { kind: "credential", credentialId: "credential-of-acme" },
    tenantId,
    endUser: { subject, permissionSetId: "ps-1", permission: {} as never, constraints: [] },
  };
}

function customerTool(principal: McpPrincipalContext) {
  return withFeedbackTool(
    {
      listTools: async () => ({ tools: [] }),
      callTool: async () => ({ content: [] }),
      listPrompts: async () => ({ prompts: [] }),
      getPrompt: async () => ({ messages: [] }),
      getManifestHash: () => "data",
    },
    {
      principal,
      surface: "project_mcp",
      request: new Request("https://northwind.hypequery.app/mcp", { method: "POST" }),
    },
  );
}

async function rowsFor(organizationId: string) {
  return db.select().from(agentFeedback).where(eq(agentFeedback.organizationId, organizationId));
}

describe("a customer's report", () => {
  it("is stored bound to the credential's project and tenant, pseudonymised and redacted", async () => {
    const tool = customerTool(customer(acme.production.id, "northwind", "auth0|ann"));
    const result = await tool.callTool("hypequery_feedback", {
      kind: "wrong_result",
      summary: "Revenue last month looks doubled for our region",
      details: "I sent Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhbm4ifQ.c2lnbmF0dXJl to the gateway",
      tool: "query_dataset",
    });
    expect(result.isError).toBeUndefined();
    const id = (result.structuredContent as { id: string }).id;

    const [row] = await db.select().from(agentFeedback).where(eq(agentFeedback.id, id));
    expect(row).toMatchObject({
      organizationId: acme.organizationId,
      projectId: acme.production.id,
      surface: "project_mcp",
      actorKind: "customer",
      actorId: null,
      tenantKey: "northwind",
      subjectHash: usageSubjectHash(acme.production.id, "northwind", "auth0|ann"),
    });
    expect(JSON.stringify(row)).not.toContain("auth0|ann");
    expect(row!.details).not.toContain("eyJhbGciOiJIUzI1NiJ9");
    expect(await rowsFor(globex.organizationId)).toEqual([]);
  });

  it("can't be filed for another tenant, project or organisation through its arguments", async () => {
    const tool = customerTool(customer(acme.production.id, "northwind", "auth0|bob"));
    for (const spoof of [
      { tenant: "globex-tenant" },
      { tenantId: "globex-tenant" },
      { project: globex.production.slug },
      { projectId: globex.production.id },
      { organizationId: globex.organizationId },
    ]) {
      const result = await tool.callTool("hypequery_feedback", {
        kind: "bug",
        summary: "spoofed",
        ...spoof,
      });
      expect(result.isError).toBe(true);
    }
    const spoofed = await db
      .select()
      .from(agentFeedback)
      .where(like(agentFeedback.summary, "spoofed%"));
    expect(spoofed).toEqual([]);
  });

  it("is rate-limited per customer, not per company credential", async () => {
    const ann = customerTool(customer(acme.staging.id, "northwind", "auth0|ann"));
    const results = [];
    for (let index = 0; index < 11; index += 1) {
      results.push(await ann.callTool("hypequery_feedback", { kind: "other", summary: "again" }));
    }
    expect(results.slice(0, 10).every((result) => !result.isError)).toBe(true);
    expect(results[10]!.isError).toBe(true);
    expect(JSON.stringify(results[10]!.content)).toContain("Retry after");

    const carl = customerTool(customer(acme.staging.id, "northwind", "auth0|carl"));
    const other = await carl.callTool("hypequery_feedback", { kind: "other", summary: "again" });
    expect(other.isError).toBeUndefined();
  });
});

describe("a member's report", () => {
  it("can't be filed into another organisation's project", async () => {
    const outcome = await recordAgentFeedback({
      reporter: {
        kind: "member",
        userId: acme.ownerId,
        organizationId: acme.organizationId,
        projectId: globex.production.id,
      },
      surface: "v1",
      report: { kind: "bug", summary: "cross-organisation attempt" },
      requestId: "req_isolation",
      userAgent: null,
    });
    expect(outcome).toEqual({ ok: false, reason: "project-not-found" });
    expect(await rowsFor(globex.organizationId)).toEqual([]);
  });

  it("from the app form keeps its technical context, and only inside its own organisation", async () => {
    const context = {
      route: "/dashboards/:dashboardId",
      viewport: "large" as const,
      build: "fc5e54cd6ebb",
      releaseIdentity: "release-7",
    };
    const filed = await recordAgentFeedback({
      reporter: {
        kind: "member",
        userId: acme.ownerId,
        organizationId: acme.organizationId,
        projectId: acme.production.id,
      },
      surface: "cloud_ui",
      report: { kind: "confusing", summary: "cloud form report", severity: "high" },
      context,
      requestId: "req_isolation_ui",
      userAgent: "Mozilla/5.0 isolation",
    });
    expect(filed.ok).toBe(true);
    const [stored] = await db
      .select()
      .from(agentFeedback)
      .where(eq(agentFeedback.requestId, "req_isolation_ui"));
    expect(stored).toMatchObject({
      organizationId: acme.organizationId,
      projectId: acme.production.id,
      surface: "cloud_ui",
      context,
    });
    // With no project selected it is filed against the organisation alone.
    const noProject = await recordAgentFeedback({
      reporter: {
        kind: "member",
        userId: acme.ownerId,
        organizationId: acme.organizationId,
        projectId: null,
      },
      surface: "cloud_ui",
      report: { kind: "other", summary: "before any project" },
      requestId: "req_isolation_ui_org",
      userAgent: null,
    });
    expect(noProject.ok).toBe(true);
    // Another organisation's project is refused, context or not.
    const crossed = await recordAgentFeedback({
      reporter: {
        kind: "member",
        userId: acme.ownerId,
        organizationId: acme.organizationId,
        projectId: globex.production.id,
      },
      surface: "cloud_ui",
      report: { kind: "bug", summary: "cross-organisation form attempt" },
      context,
      requestId: "req_isolation_ui_crossed",
      userAgent: null,
    });
    expect(crossed).toEqual({ ok: false, reason: "project-not-found" });
    expect(await rowsFor(globex.organizationId)).toEqual([]);
  });

  it("goes through /v1 with a management token, for its own organisation's projects only", async () => {
    const issued = await createManagementToken({
      userId: acme.ownerId,
      organizationId: acme.organizationId,
      label: "isolation",
      createdVia: "cli",
    });
    const post = (body: unknown) => {
      const url = new URL("http://localhost:3000/v1/feedback");
      return handleOperationRequest(
        new Request(url, {
          method: "POST",
          headers: {
            authorization: `Bearer ${issued.token}`,
            "content-type": "application/json",
            "user-agent": "hypequery-cli/0.40",
          },
          body: JSON.stringify(body),
        }),
        ["feedback"],
      );
    };

    const refused = await post({ kind: "bug", summary: "x", project: onlyInGlobex });
    expect(refused.status).toBe(404);
    expect(await rowsFor(globex.organizationId)).toEqual([]);

    const accepted = await post({
      kind: "confusing",
      summary: "deploy said password=hunter2 was wrong",
      project: acme.production.slug,
    });
    expect(accepted.status).toBe(200);
    const { id } = (await accepted.json()) as { id: string };
    const [row] = await db.select().from(agentFeedback).where(eq(agentFeedback.id, id));
    expect(row).toMatchObject({
      organizationId: acme.organizationId,
      projectId: acme.production.id,
      surface: "v1",
      actorKind: "member",
      actorId: acme.ownerId,
      client: "hypequery-cli/0.40",
    });
    expect(row!.summary).not.toContain("hunter2");
  });
});

describe("clustering and the digest", () => {
  it("clusters every stored report and shows this week's in the digest", async () => {
    const result = await clusterAgentFeedback();
    expect(result.clustered).toBeGreaterThan(0);
    const unclustered = await db.execute(
      sql`SELECT count(*)::int AS n FROM agent_feedback WHERE cluster_id IS NULL`,
    );
    expect(Number((unclustered.rows[0] as { n: unknown }).n)).toBe(0);

    const until = new Date(Date.now() + 60_000);
    const digest = await loadFeedbackDigest({
      since: new Date(until.getTime() - 7 * 24 * 60 * 60 * 1000),
      until,
    });
    const titles = digest.clusters.map((cluster) => cluster.title);
    expect(titles).toContain("Revenue last month looks doubled for our region");
    // Eleven "again" reports from two customers on one project are one cluster.
    const again = digest.clusters.find((cluster) => cluster.title === "again");
    expect(again).toMatchObject({ reportsThisWeek: 11, customerReports: 11, organizations: 1 });
  });
});

describe("retention", () => {
  it("deletes reports past 180 days and the old clusters they leave empty, and keeps the rest", async () => {
    const day = 24 * 60 * 60 * 1000;
    const old = new Date(Date.now() - 200 * day);
    const recent = new Date(Date.now() - 10 * day);
    const [emptied, stillUsed] = [randomUUID(), randomUUID()];
    await db.insert(agentFeedbackCluster).values(
      [emptied, stillUsed].map((id) => ({
        id,
        groupKey: "v1|-|-",
        surface: "v1",
        title: `retention ${id}`,
        signature: ["retention"],
        createdAt: old,
      })),
    );
    const report = (createdAt: Date, clusterId: string | null) => ({
      id: randomUUID(),
      organizationId: acme.organizationId,
      surface: "v1",
      actorKind: "member",
      actorId: acme.ownerId,
      kind: "bug",
      summary: "retention",
      requestId: randomUUID(),
      clusterId,
      createdAt,
    });
    const expiring = [report(old, emptied), report(old, stillUsed), report(old, null)];
    const kept = report(recent, stillUsed);
    await db.insert(agentFeedback).values([...expiring, kept]);

    const result = await clusterAgentFeedback();
    expect(result.expired.reports).toBeGreaterThanOrEqual(3);
    const left = await db
      .select({ id: agentFeedback.id })
      .from(agentFeedback)
      .where(
        inArray(
          agentFeedback.id,
          [...expiring, kept].map((row) => row.id),
        ),
      );
    expect(left.map((row) => row.id)).toEqual([kept.id]);
    const clusters = await db
      .select({ id: agentFeedbackCluster.id })
      .from(agentFeedbackCluster)
      .where(inArray(agentFeedbackCluster.id, [emptied, stillUsed]));
    // The cluster a newer report still points at stays for it.
    expect(clusters.map((row) => row.id)).toEqual([stillUsed]);
    // This week's reports, filed by the tests above, are untouched.
    const remaining = await db.execute(
      sql`SELECT count(*)::int AS n FROM agent_feedback WHERE created_at > now() - interval '7 days' AND id <> ${kept.id}`,
    );
    expect(Number((remaining.rows[0] as { n: unknown }).n)).toBeGreaterThan(0);
  });
});
