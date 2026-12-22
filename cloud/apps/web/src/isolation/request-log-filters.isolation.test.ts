import { randomUUID } from "node:crypto";
import { validateProtocolSemanticQuery, type ProtocolDatasetQuery } from "@hypequery/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/db";
import { deploymentDrafts, gatewayCredentials, semanticDrafts } from "@/db/schema";
import { readDraftBreakingWarning } from "@/lib/deployments/impact/draft-impact";
import {
  getRequestLogOverview,
  readBreakingUsageRows,
  recordGatewayRequest,
  type RecordGatewayRequestInput,
} from "@/lib/request-logs/store";
import {
  contract,
  purgeIsolationRows,
  seedOrganisation,
  type SeededProject,
  type SeededOrganisation,
} from "./fixtures";

let acme: SeededOrganisation;
let globex: SeededOrganisation;
let acmeKey: string;
let globexKey: string;
const draftId = randomUUID();
const since = new Date(Date.now() - 60 * 60 * 1_000);

async function seedKey(project: SeededProject, ownerId: string, label: string) {
  const [row] = await db
    .insert(gatewayCredentials)
    .values({
      projectId: project.id,
      createdByUserId: ownerId,
      label,
      hashedToken: randomUUID(),
      tokenPrefix: "fixture",
      expiresAt: new Date("2030-01-01"),
    })
    .returning({ id: gatewayCredentials.id });
  return row!.id;
}

function request(
  project: SeededProject,
  overrides: Partial<RecordGatewayRequestInput>,
): RecordGatewayRequestInput {
  const startedAt = new Date();
  return {
    requestId: randomUUID(),
    traceId: randomUUID().replaceAll("-", ""),
    projectId: project.id,
    transport: "rest",
    operation: "dataset-query",
    datasetName: "orders",
    method: "POST",
    path: "/api/analytics/datasets/orders/query",
    requestBody: validateProtocolSemanticQuery({
      kind: "dataset",
      dataset: "orders",
      measures: ["revenue"],
    }) as ProtocolDatasetQuery,
    status: 200,
    durationMs: 5,
    cacheStatus: "not-applicable",
    actorKind: "credential",
    actorId: acmeKey,
    outcomeCategory: "success",
    startedAt,
    completedAt: startedAt,
    ...overrides,
  };
}

const ids = {
  publishedKey: randomUUID(),
  publishedMcp: randomUUID(),
  publishedApp: randomUUID(),
  draftKey: randomUUID(),
  otherOrg: randomUUID(),
  otherProject: randomUUID(),
};

beforeAll(async () => {
  await purgeIsolationRows();
  acme = await seedOrganisation("request-log-filters-acme");
  globex = await seedOrganisation("request-log-filters-globex");
  acmeKey = await seedKey(acme.production, acme.ownerId, "Billing export");
  globexKey = await seedKey(globex.production, globex.ownerId, "Globex key");

  await recordGatewayRequest(request(acme.production, { requestId: ids.publishedKey }));
  await recordGatewayRequest(
    request(acme.production, {
      requestId: ids.publishedMcp,
      transport: "mcp",
      method: "MCP",
      path: "/query_dataset",
      actorKind: "session",
      actorId: acme.ownerId,
    }),
  );
  await recordGatewayRequest(
    request(acme.production, {
      requestId: ids.publishedApp,
      actorKind: "session",
      actorId: acme.ownerId,
    }),
  );
  await recordGatewayRequest(request(acme.production, { requestId: ids.draftKey, draftId }));
  // The same draft ID and key shapes in another organisation and another project.
  await recordGatewayRequest(
    request(globex.production, { requestId: ids.otherOrg, draftId, actorId: globexKey }),
  );
  await recordGatewayRequest(request(acme.other, { requestId: ids.otherProject, draftId }));
});

afterAll(async () => {
  await purgeIsolationRows();
});

const requestIds = async (
  project: SeededProject,
  options: Parameters<typeof getRequestLogOverview>[1],
) =>
  (await getRequestLogOverview(project.id, { since, ...options })).entries
    .map((entry) => entry.requestId)
    .sort();

describe("request log target and source filters", () => {
  it("separates Published from one draft inside the caller's project", async () => {
    await expect(requestIds(acme.production, { target: { kind: "published" } })).resolves.toEqual(
      [ids.publishedKey, ids.publishedMcp, ids.publishedApp].sort(),
    );
    await expect(
      requestIds(acme.production, { target: { kind: "draft", draftId } }),
    ).resolves.toEqual([ids.draftKey]);
    await expect(
      requestIds(globex.production, { target: { kind: "draft", draftId } }),
    ).resolves.toEqual([ids.otherOrg]);
    await expect(requestIds(acme.other, { target: { kind: "draft", draftId } })).resolves.toEqual([
      ids.otherProject,
    ]);
  });

  it("filters by source", async () => {
    await expect(requestIds(acme.production, { source: "api" })).resolves.toEqual(
      [ids.publishedKey, ids.draftKey].sort(),
    );
    await expect(requestIds(acme.production, { source: "mcp" })).resolves.toEqual([
      ids.publishedMcp,
    ]);
    await expect(requestIds(acme.production, { source: "app" })).resolves.toEqual([
      ids.publishedApp,
    ]);
  });

  it("returns draft IDs on entries", async () => {
    const overview = await getRequestLogOverview(acme.production.id, { since });
    expect(overview.entries.find((entry) => entry.requestId === ids.draftKey)?.draftId).toBe(
      draftId,
    );
    expect(overview.entries.find((entry) => entry.requestId === ids.publishedKey)?.draftId).toBe(
      null,
    );
  });
});

describe("breaking usage rows", () => {
  it("groups Published key and MCP traffic of one project, with labels", async () => {
    const { rows, truncated } = await readBreakingUsageRows(acme.production.id, {
      since,
      datasets: ["orders"],
    });
    expect(truncated).toBe(false);
    expect(
      rows
        .map((row) => ({
          actorKind: row.actorKind,
          actorId: row.actorId,
          label: row.actorLabel,
          transport: row.transport,
          requests: row.requests,
        }))
        .sort((a, b) => a.transport.localeCompare(b.transport)),
    ).toEqual([
      // MCP by a member's grant; the draft row and the app session are excluded.
      {
        actorKind: "session",
        actorId: acme.ownerId,
        label: expect.stringMatching(/^MCP · /),
        transport: "mcp",
        requests: 1,
      },
      {
        actorKind: "credential",
        actorId: acmeKey,
        label: "Billing export",
        transport: "rest",
        requests: 1,
      },
    ]);
  });

  it("never returns another organisation's or project's rows", async () => {
    const { rows } = await readBreakingUsageRows(globex.production.id, {
      since,
      datasets: ["orders"],
    });
    expect(rows).toEqual([]);
  });

  it("warns that a chat draft removing a measure breaks the key that uses it", async () => {
    const chatDraftId = randomUUID();
    await db.insert(deploymentDrafts).values({
      id: chatDraftId,
      projectId: acme.production.id,
      name: "drop-revenue",
      source: "chat",
      baseRevision: acme.production.revision,
      createdByUserId: acme.ownerId,
    });
    const working = contract(acme.production.table);
    working.datasets[0]!.measures = [];
    await db.insert(semanticDrafts).values({
      deploymentDraftId: chatDraftId,
      projectId: acme.production.id,
      contract: working as never,
      schema: { tables: [] } as never,
      createdByUserId: acme.ownerId,
    });

    const warning = await readDraftBreakingWarning(acme.production.id, acme.production.target, {
      id: chatDraftId,
      name: "drop-revenue",
      source: "chat",
      latestReleaseIdentity: null,
    });
    expect(warning?.fields.map((field) => field.label)).toEqual(["orders.revenue"]);
    expect(warning?.callers.map((caller) => [caller.label, caller.fields])).toEqual(
      expect.arrayContaining([
        ["Billing export", ["orders.revenue"]],
        [expect.stringMatching(/^MCP · /), ["orders.revenue"]],
      ]),
    );
    expect(warning?.callers).toHaveLength(2);

    // The same draft in another organisation's project finds no draft model.
    await expect(
      readDraftBreakingWarning(globex.production.id, globex.production.target, {
        id: chatDraftId,
        name: "drop-revenue",
        source: "chat",
        latestReleaseIdentity: null,
      }),
    ).resolves.toBeUndefined();
  });
});
