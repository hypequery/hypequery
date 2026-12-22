import { randomUUID } from "node:crypto";
import { validateProtocolSemanticQuery } from "@hypequery/protocol";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/db";
import { deploymentActivations } from "@/db/schema";
import type { OperationActor } from "@/lib/operations/define";
import { logsGet } from "@/lib/operations/observability";
import { runOperation } from "@/lib/operations/run";
import { getRequestLogEntry, recordGatewayRequest } from "@/lib/request-logs/store";
import { purgeIsolationRows, seedOrganisation, type SeededOrganisation } from "./fixtures";

let company: SeededOrganisation;
let stranger: SeededOrganisation;
const requestId = randomUUID();
const subjectHash = "e".repeat(64);

function actor(organisation: SeededOrganisation, role = "admin"): OperationActor {
  return {
    userId: organisation.ownerId,
    organizationId: organisation.organizationId,
    organizationSlug: organisation.organizationId,
    role,
    via: "bearer",
  };
}

const explain = (who: OperationActor, project: string, id = requestId) =>
  runOperation(
    logsGet,
    who,
    { project, requestId: id },
    {
      requestId: "req_isolation",
      origin: "https://cloud.hypequery.com",
    },
  );

beforeAll(async () => {
  await purgeIsolationRows();
  company = await seedOrganisation("request-explain");
  stranger = await seedOrganisation("request-explain-other");
  // The activation that served the answer was published as v3.
  await db
    .update(deploymentActivations)
    .set({ publishedVersion: 3 })
    .where(eq(deploymentActivations.revision, company.production.revision));
  const [release] = await db
    .select({ releaseIdentity: deploymentActivations.releaseIdentity })
    .from(deploymentActivations)
    .where(eq(deploymentActivations.revision, company.production.revision));
  const query = validateProtocolSemanticQuery({
    kind: "dataset",
    dataset: "shipments",
    measures: ["late"],
  });
  if (query.kind !== "dataset") throw new Error("Expected a dataset query.");
  const startedAt = new Date();
  await recordGatewayRequest({
    requestId,
    traceId: randomUUID().replaceAll("-", ""),
    projectId: company.production.id,
    transport: "mcp",
    operation: "dataset-query",
    datasetName: "shipments",
    activationRevision: company.production.revision,
    releaseIdentity: release!.releaseIdentity,
    method: "MCP",
    path: "/query_dataset",
    requestBody: query,
    status: 200,
    durationMs: 42,
    cacheStatus: "not-applicable",
    actorKind: "session",
    actorId: company.ownerId,
    tenantId: "northwind",
    endUserSubjectHash: subjectHash,
    outcomeCategory: "success",
    responseRows: 37,
    startedAt,
    completedAt: startedAt,
  });
});

afterAll(async () => {
  await purgeIsolationRows();
});

describe("explaining one answer by request ID", () => {
  it("finds the request in its own project with customer, pseudonym, release, version and query", async () => {
    const result = (await explain(actor(company), company.production.slug)) as {
      entry: Record<string, unknown>;
    };
    expect(result.entry).toMatchObject({
      requestId,
      tenantId: "northwind",
      endUser: { subjectHash, label: null },
      datasetName: "shipments",
      activationRevision: company.production.revision,
      releaseVersion: "v3",
      requestBody: { kind: "dataset", dataset: "shipments", measures: ["late"] },
      durationMs: 42,
      responseRows: 37,
    });
    expect(result.entry.releaseIdentity).toMatch(/\S/);
  });

  it("keeps the query from viewers who may not see bodies", async () => {
    const entry = await getRequestLogEntry(company.production.id, requestId);
    expect(entry?.requestBody).toBeNull();
    expect(entry?.releaseVersion).toBe("v3");
  });

  it("is not found from a sibling project of the same organisation", async () => {
    for (const project of [company.staging, company.other]) {
      expect(await getRequestLogEntry(project.id, requestId)).toBeNull();
      await expect(explain(actor(company), project.slug)).rejects.toMatchObject({
        code: "REQUEST_NOT_FOUND",
      });
    }
  });

  it("is not found from another organisation, by its own project or by naming this one", async () => {
    expect(
      await getRequestLogEntry(stranger.production.id, requestId, { includeRequestBodies: true }),
    ).toBeNull();
    await expect(explain(actor(stranger), stranger.production.slug)).rejects.toMatchObject({
      code: "REQUEST_NOT_FOUND",
    });
    // Slugs are per organisation: the same slug names the stranger's own
    // project, or none, and either way never this one.
    await expect(explain(actor(stranger), company.production.slug)).rejects.toMatchObject({
      code: expect.stringMatching(/^(REQUEST|PROJECT)_NOT_FOUND$/),
    });
  });

  it("is not found from a token limited to another project", async () => {
    await expect(
      explain(
        {
          ...actor(company),
          via: "management-token",
          managementToken: { id: "token", capabilities: null, projectId: company.staging.id },
        },
        company.production.slug,
      ),
    ).rejects.toMatchObject({ code: "PROJECT_NOT_FOUND" });
  });

  it("is not found once past retention, before cleanup removes it", async () => {
    const later = new Date(Date.now() + 8 * 24 * 60 * 60 * 1_000);
    expect(await getRequestLogEntry(company.production.id, requestId, { now: later })).toBeNull();
  });
});
