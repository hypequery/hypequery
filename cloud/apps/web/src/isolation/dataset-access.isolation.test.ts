import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Datasets limited to groups, against a real Postgres: who is in a group, their
 * role and the limits are SQL read on every query, so mocks can't test them.
 * Queries run through the real gateway as far as the executor, whose data plane
 * enforces the record they carry (`apps/executor/src/execution.test.ts`). The
 * plan is mocked per test: enforcement must never ask about it.
 */

const plan = vi.hoisted(() => ({ enabled: true, reads: 0 }));
vi.mock("@/lib/billing/organization-entitlements", () => ({
  organizationHasEntitlement: async () => {
    plan.reads += 1;
    return plan.enabled;
  },
}));

// These ask far more often than a person does.
vi.mock("@/lib/limits/shared-limiter", async (original) => ({
  ...(await original<object>()),
  datasetExecutionLimiter: {
    acquire: async () => ({ allowed: true, release: () => undefined }),
  },
}));

import { randomUUID } from "node:crypto";
import { and, eq, like } from "drizzle-orm";
import { db } from "@/db";
import { auditEvents, member } from "@/db/schema";
import { addGroupMember, createGroup } from "@/ee/dashboard-access/store";
import { createDatasetLimit, grantDataset } from "@/ee/dataset-access/store";
import type { AnalysisDocument } from "@/lib/analyses/document";
import { memberRunQuery } from "@/lib/analyses/member-query";
import { claimTurn, createPublishedThread, finishTurn, readThread } from "@/lib/assistant/threads";
import type { AnyDataset } from "@/lib/contracts";
import {
  cloudDeploymentAuthenticator,
  cloudDeploymentControlAuthorizer,
  cloudDeploymentSubmissionAuthorizer,
  type CloudDeploymentPrincipal,
} from "@/lib/control-plane/access";
import { readActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import { deleteGroup, removeGroupMember } from "@/lib/dashboards/group-store";
import { handleDashboardsRequest } from "@/lib/dashboards/handler";
import { createDashboard, setDashboardShared } from "@/lib/dashboards/store";
import { memoryTileStore, tileCache } from "@/lib/dashboards/tile-cache";
import {
  ORDERS,
  PAYROLL,
  publicDataset,
  release,
  VISITS,
} from "@/lib/dataset-access/dataset-access.fixture";
import {
  readDatasetLimits,
  removeDatasetLimit,
  revokeDatasetGrant,
} from "@/lib/dataset-access/limit-store";
import { datasetIdentity } from "@/lib/dataset-access/rules";
import { createDeploymentCredential } from "@/lib/deployment-credentials/store";
import { createGatewayCredential } from "@/lib/gateway-credentials/store";
import { handleExecuteRequest } from "@/lib/gateway/execute-handler";
import { requestLogDatasetScope } from "@/lib/request-logs/dataset-scope";
import { getRequestLogOverview, recordGatewayRequest } from "@/lib/request-logs/store";
import {
  addMember,
  purgeIsolationRows,
  seedOrganisation,
  seedUser,
  type SeededOrganisation,
} from "./fixtures";

const MODEL = release(PAYROLL, ORDERS, VISITS);
const KNOWN = MODEL.datasets.map((dataset) => datasetIdentity(dataset as AnyDataset));
const PAYROLL_IDENTITY = { name: "payroll", tables: ["hr.payroll"] };

let acme: SeededOrganisation;
let globex: SeededOrganisation;
/** Acme's people: an Owner, an Admin, Finn (in Finance), Dev (a Developer) and Ann (an Analyst). */
let admin: string;
let finn: string;
let dev: string;
let ann: string;
let finance: string;
let counter = 0;

const actor = (userId = acme.ownerId) => ({
  organizationId: acme.organizationId,
  userId,
  projectId: acme.production.id,
});
const membership = async (userId: string) =>
  (
    await db
      .select({ id: member.id })
      .from(member)
      .where(and(eq(member.userId, userId), eq(member.organizationId, acme.organizationId)))
  )[0]!.id;
async function group(...userIds: string[]) {
  const made = await createGroup(actor(), `group ${++counter}`);
  if (typeof made === "string") throw new Error(made);
  for (const userId of userIds) await addGroupMember(actor(), made.id, await membership(userId));
  return made.id;
}
async function limitPayroll(groupId = finance) {
  expect(await createDatasetLimit(actor(), PAYROLL_IDENTITY, KNOWN, groupId)).toBe("limited");
  return (await readDatasetLimits(acme.production.id))[0]!.id;
}

/** What reached the executor: one envelope per query. */
const sent: { operation: { dataset: string }; fieldVisibility?: { datasets: object } }[] = [];
const session = (userId: string, deployment?: object) =>
  memberRunQuery({
    request: new Request("http://localhost:3000/api/assistant/answers", { method: "POST" }),
    member: { userId },
    target: acme.production.target,
    ...(deployment
      ? {
          readActive: async () =>
            ({
              ...(await readActiveDeploymentContract(acme.production.target))!,
              deployment,
            }) as never,
        }
      : {}),
  });
const TOTAL = { measures: ["total"] };
/** Whether the member's query on a dataset ran, checked against what the executor was sent. */
async function runs(userId: string, dataset = "payroll", deployment?: object) {
  sent.length = 0;
  const outcome = await session(userId, deployment)(dataset, TOTAL);
  expect(sent.length).toBe(outcome.ok ? 1 : 0);
  if (!outcome.ok)
    // Exactly what a dataset that doesn't exist answers.
    expect(outcome).toEqual({
      ok: false,
      status: 404,
      message: `There is no dataset named "${dataset}".`,
    });
  return outcome.ok;
}

beforeAll(async () => {
  await purgeIsolationRows();
  acme = await seedOrganisation("acme", { productionContract: () => MODEL });
  globex = await seedOrganisation("globex", { productionContract: () => MODEL });
  [admin, finn, dev, ann] = await Promise.all([
    seedUser("acme-admin"),
    seedUser("acme-finn"),
    seedUser("acme-dev"),
    seedUser("acme-ann"),
  ]);
  await addMember(acme.organizationId, admin, "admin");
  for (const userId of [finn, dev]) await addMember(acme.organizationId, userId, "member");
  await addMember(acme.organizationId, ann, "analyst");
});
afterAll(purgeIsolationRows);
beforeEach(async () => {
  plan.enabled = true;
  plan.reads = 0;
  sent.length = 0;
  vi.stubEnv("HYPEQUERY_EXECUTOR_URL", "http://executor.internal");
  vi.stubEnv("HYPEQUERY_EXECUTOR_TOKEN", "executor-token-that-is-long-enough-to-pass");
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const envelope = JSON.parse(String(init.body));
    sent.push(envelope);
    return Response.json({
      ok: true,
      result: {
        kind: "hypequery-semantic-invocation-result",
        version: 1,
        activationRevision: envelope.activationRevision,
        data: [{ total: 7 }],
        meta: { rowCount: 1 },
      },
    });
  });
  for (const limit of await readDatasetLimits(acme.production.id))
    await removeDatasetLimit(actor(), limit.id);
  finance = await group(finn);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("who can query a limited dataset", () => {
  it("is its groups, Owners and Admins; every other dataset stays open to all", async () => {
    const everyone = [acme.ownerId, admin, finn, dev, ann];
    for (const userId of everyone) expect(await runs(userId)).toBe(true);
    await limitPayroll();
    for (const userId of [acme.ownerId, admin, finn]) {
      expect(await runs(userId)).toBe(true);
      expect(sent[0]).not.toHaveProperty("fieldVisibility");
    }
    for (const userId of [dev, ann]) {
      expect(await runs(userId)).toBe(false);
      expect(await runs(userId, "visits")).toBe(true);
    }
  });

  it("goes with every query on another dataset, so a join can't reach it", async () => {
    await limitPayroll();
    expect(await runs(dev, "orders")).toBe(true);
    expect(Object.keys(sent[0]!.fieldVisibility!.datasets).sort()).toEqual(["orders", "visits"]);
  });

  it("is read on each query: leaving a group, or a role, takes effect in an open chat", async () => {
    await limitPayroll();
    const chat = session(finn);
    expect((await chat("payroll", TOTAL)).ok).toBe(true);
    await removeGroupMember(actor(), finance, await membership(finn));
    expect((await chat("payroll", TOTAL)).ok).toBe(false);
    await addGroupMember(actor(), finance, await membership(finn));
    expect((await chat("payroll", TOTAL)).ok).toBe(true);

    const asAdmin = session(admin);
    expect((await asAdmin("payroll", TOTAL)).ok).toBe(true);
    const role = (value: string) =>
      db
        .update(member)
        .set({ role: value })
        .where(and(eq(member.userId, admin), eq(member.organizationId, acme.organizationId)));
    await role("member");
    try {
      expect((await asAdmin("payroll", TOTAL)).ok).toBe(false);
    } finally {
      await role("admin");
    }
  });

  it("holds with no licence, and never asks about one", async () => {
    await limitPayroll();
    plan.enabled = false;
    plan.reads = 0;
    expect(await runs(dev)).toBe(false);
    expect(await runs(finn)).toBe(true);
    expect(plan.reads).toBe(0);
  });

  it("stays limited when its group is deleted or its last grant revoked, until opened", async () => {
    let limit = await limitPayroll();
    expect(await revokeDatasetGrant(actor(), limit, finance)).toBe(true);
    expect(await revokeDatasetGrant(actor(), limit, finance)).toBe(false);
    expect(await runs(finn)).toBe(false);
    expect(await grantDataset(actor(), limit, finance)).toBe(true);
    expect(await runs(finn)).toBe(true);
    await deleteGroup(actor(), finance);
    expect(await runs(finn)).toBe(false);
    expect(await runs(admin)).toBe(true);
    limit = (await readDatasetLimits(acme.production.id))[0]!.id;
    expect(await removeDatasetLimit(actor(), limit)).toBe(true);
    expect(await runs(dev)).toBe(true);
  });
});

describe("a dataset renamed, replaced or rolled back", () => {
  const ORDERS_ALONE = publicDataset("orders", "sales.orders");

  it("stays closed under a new name, at a new table, and when both change", async () => {
    await limitPayroll();
    const renamed = release(publicDataset("salaries", "hr.payroll"), ORDERS_ALONE, VISITS);
    const moved = release(publicDataset("payroll", "hr.payroll_v2"), VISITS);
    const replaced = release(publicDataset("salaries", "hr.wages"), ORDERS_ALONE, VISITS);
    for (const [name, model] of [
      ["salaries", renamed],
      ["payroll", moved],
      ["salaries", replaced],
    ] as const) {
      expect(await runs(dev, name, model), name).toBe(false);
      expect(await runs(finn, name, model), name).toBe(true);
      expect(await runs(dev, "visits", model)).toBe(true);
    }
  });

  it("is closed again by a rollback, with nothing to do", async () => {
    await limitPayroll();
    expect(await runs(dev, "visits", release(VISITS))).toBe(true);
    expect(await runs(dev, "payroll", MODEL)).toBe(false);
  });

  it("closes a second dataset over the same table", async () => {
    await limitPayroll();
    const copy = release(PAYROLL, publicDataset("copy", "hr.payroll"));
    expect(await runs(dev, "copy", copy)).toBe(false);
    expect(await runs(finn, "copy", copy)).toBe(true);
  });
});

describe("changing what the project publishes", () => {
  type Principal = CloudDeploymentPrincipal;
  const sessionOf = (userId: string): Principal => ({ kind: "session", userId });
  const tokenOf = (userId: string): Principal => ({
    kind: "management-token",
    userId,
    tokenId: "t",
    organizationId: acme.organizationId,
    projectId: null,
    capabilities: null,
  });
  /** A real credential, read back as a request's would be. */
  async function credentialOf(userId: string, kind: "cli" | "manual") {
    const { token } = await createDeploymentCredential({
      projectId: acme.production.id,
      createdByUserId: userId,
      label: kind,
      kind,
    });
    return (await cloudDeploymentAuthenticator.authenticate({ token }))!;
  }
  const target = () => acme.production.target;
  const submits = (principal: Principal) =>
    cloudDeploymentSubmissionAuthorizer
      .authorize({
        principal,
        target: target(),
        releaseIdentity: "a".repeat(64),
        bundleIdentity: "b".repeat(64),
      })
      .catch((error: Error) => error.message);
  const controls = (principal: Principal, action: "activate" | "read-current-activation") =>
    cloudDeploymentControlAuthorizer.authorize({ principal, action, target: target() });
  /** Credentials, a CLI's or a deploy key, only upload; an upload goes live by itself. */
  const activates = (principal: Principal) => principal.kind !== "credential";
  const everyWay = async (userId: string) => [
    sessionOf(userId),
    tokenOf(userId),
    await credentialOf(userId, "cli"),
  ];

  it("is as before in a project with groups but no limits", async () => {
    for (const principal of await everyWay(dev)) {
      expect(await submits(principal)).toBe(true);
      expect(await controls(principal, "activate")).toBe(activates(principal));
    }
  });

  it("is refused to a Developer outside the groups, however they sign in", async () => {
    const limit = await limitPayroll();
    for (const principal of await everyWay(dev)) {
      expect(await submits(principal)).toMatch(/can't publish or roll back/);
      expect(await controls(principal, "activate")).toBe(false);
      // What is live can still be asked: it names no dataset.
      expect(await controls(principal, "read-current-activation")).toBe(activates(principal));
    }
    for (const userId of [acme.ownerId, admin, finn])
      for (const principal of await everyWay(userId)) {
        expect(await submits(principal)).toBe(true);
        expect(await controls(principal, "activate")).toBe(activates(principal));
      }
    // Another project of theirs has no limits, so nothing changes there.
    expect(
      await cloudDeploymentControlAuthorizer.authorize({
        principal: sessionOf(dev),
        action: "activate",
        target: acme.staging.target,
      }),
    ).toBe(true);
    await grantDataset(actor(), limit, await group(dev));
    expect(await submits(sessionOf(dev))).toBe(true);
  });

  it("stays open to a deploy key, whoever made it", async () => {
    await limitPayroll();
    const key = await credentialOf(dev, "manual");
    expect(await submits(key)).toBe(true);
  });
});

describe("callers that aren't members", () => {
  it("an API key queries as before, whoever made it", async () => {
    const { token } = await createGatewayCredential({
      projectId: acme.production.id,
      createdByUserId: dev,
      label: "key",
      roles: ["analyst"],
      scopes: [],
    });
    const ask = async () => {
      sent.length = 0;
      const response = await handleExecuteRequest(
        new Request("http://localhost:3000/api/analytics/datasets/payroll/query", {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify(TOTAL),
        }),
        ["api", "analytics", "datasets", "payroll", "query"],
        { target: acme.production.target, readSnapshot: readActiveDeploymentContract },
      );
      const { requestId: _id, ...envelope } = sent[0] as unknown as Record<string, unknown>;
      expect(_id).toBeTruthy();
      return { status: response.status, envelope };
    };
    const before = await ask();
    expect(before.status).toBe(200);
    await limitPayroll();
    expect(await ask()).toEqual(before);
    expect(before.envelope).not.toHaveProperty("fieldVisibility");
  });
});

describe("shared dashboards", () => {
  const tile = (id: string, dataset: string) => ({
    id,
    title: `About ${dataset}`,
    dataset,
    query: { dimensions: [], measures: ["total"] },
    chart: { type: "table" as const },
  });
  const DOCUMENT = {
    version: 1,
    title: "Company",
    tiles: [tile("t1", "payroll"), tile("t2", "visits")],
    filters: [],
  } as AnalysisDocument;
  // One cache for everybody, as an instance has.
  const cache = tileCache(memoryTileStore());
  const api = async (userId: string, method: string, path: string, body?: unknown) => {
    const response = await handleDashboardsRequest(
      new Request(`http://localhost:3000/api/dashboards/${path}`, {
        method,
        headers: {
          origin: "http://localhost:3000",
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      path.split("/"),
      {
        authorize: async () => ({
          userId,
          role: "member",
          scope: { projectId: acme.production.id },
          target: acme.production.target,
        }),
        tileCache: cache,
      },
    );
    return { status: response.status, body: await response.text() };
  };

  it("say a tile has no access, without what it was about, and never answer from the cache", async () => {
    const viewer = { projectId: acme.production.id, userId: finn };
    const { id } = await createDashboard(viewer, DOCUMENT, "user");
    await setDashboardShared(viewer, id, true);
    await limitPayroll();
    const query = (userId: string, tileId: string) =>
      api(userId, "POST", `${id}/tiles/${tileId}/query`, {});
    // Finn's run is cached first.
    expect((await query(finn, "t1")).status).toBe(200);
    expect((await query(finn, "t1")).status).toBe(200);
    expect(sent).toHaveLength(1);

    const refused = await query(dev, "t1");
    expect(refused.status).toBe(403);
    expect(refused.body).not.toMatch(/payroll|total|7/);
    expect(sent).toHaveLength(1);
    expect((await query(dev, "t2")).status).toBe(200);

    const seen = await api(dev, "GET", `${id}/view`);
    expect(seen.status).toBe(200);
    expect(seen.body).toContain('"noAccess":true');
    expect(seen.body).not.toContain("payroll");
    expect((await api(finn, "GET", `${id}/view`)).body).toContain("payroll");

    // A preview asks for the dataset by name: it doesn't exist, as far as Dev can tell.
    const preview = async (dataset: string) => {
      const answer = await api(dev, "POST", "tiles/query", {
        tile: tile("p", dataset),
        view: { filters: [] },
      });
      return { ...answer, body: answer.body.replaceAll(dataset, "X") };
    };
    expect(await preview("payroll")).toEqual(await preview("made_up"));
    // Nor is it in the tile editor.
    expect((await api(dev, "GET", "fields")).body).not.toContain("payroll");
  });
});

describe("what was kept from before", () => {
  async function chatOver(dataset: string) {
    const owner = { projectId: acme.production.id, userId: finn };
    const id = await createPublishedThread(owner, "Totals");
    const claim = (await claimTurn(owner, id))!.claim;
    await finishTurn(
      owner,
      id,
      {
        messages: [
          { role: "user", content: "Totals?" },
          {
            role: "assistant",
            content: [{ type: "tool_use", id: "t1", name: "run_query", input: { dataset } }],
          },
          {
            role: "user",
            content: [{ type: "tool_result", tool_use_id: "t1", content: '{"rows":[]}' }],
          },
        ],
        entries: [],
        contextTokens: 1,
      },
      claim,
    );
    return () => readThread(owner, id);
  }

  it("a chat that used the dataset closes when its member leaves the group", async () => {
    const [closed, open] = [await chatOver("payroll"), await chatOver("visits")];
    const limit = await limitPayroll();
    expect(await closed()).not.toBeNull();
    await revokeDatasetGrant(actor(), limit, finance);
    await expect(closed()).rejects.toThrow("no longer have access");
    expect(await open()).not.toBeNull();
    await removeDatasetLimit(actor(), limit);
    expect(await closed()).not.toBeNull();
  });

  it("request logs leave its requests out, and the queries of the rest", async () => {
    const startedAt = new Date();
    const log = (datasetName: string | null) =>
      recordGatewayRequest({
        requestId: randomUUID(),
        traceId: randomUUID().replaceAll("-", ""),
        projectId: acme.production.id,
        transport: "rest",
        operation: "dataset-query",
        datasetName,
        method: "POST",
        path: `/api/analytics/datasets/${datasetName}/query`,
        requestBody: {
          kind: "dataset",
          dataset: "orders",
          dimensions: ["pay.region"],
        } as never,
        status: 200,
        durationMs: 5,
        cacheStatus: "not-applicable",
        actorKind: "session",
        actorId: finn,
        outcomeCategory: "success",
        startedAt,
        completedAt: startedAt,
      });
    for (const name of ["payroll", "orders", null]) await log(name);
    await limitPayroll();
    const scopeOf = (userId: string) =>
      requestLogDatasetScope({ projectId: acme.production.id, userId }, acme.production.target);
    expect(await scopeOf(finn)).toBeNull();
    const scope = (await scopeOf(dev))!;
    const { entries } = await getRequestLogOverview(acme.production.id, {
      ...scope,
      includeRequestBodies: true,
    });
    expect(entries.length).toBeGreaterThan(0);
    expect(JSON.stringify(entries)).not.toMatch(/payroll|pay\.region/);
  });
});

describe("limits belong to one project, and are recorded", () => {
  it("can't be made, read or changed from another organisation or project", async () => {
    const limit = await limitPayroll();
    const theirs = {
      organizationId: globex.organizationId,
      userId: globex.ownerId,
      projectId: globex.production.id,
    };
    const sibling = { ...actor(), projectId: acme.staging.id };
    for (const other of [theirs, sibling]) {
      expect(await grantDataset(other, limit, finance)).toBe(false);
      expect(await revokeDatasetGrant(other, limit, finance)).toBe(false);
      expect(await removeDatasetLimit(other, limit)).toBe(false);
      expect(await readDatasetLimits(other.projectId)).toEqual([]);
    }
    // Nor can another organisation's group be given one, or a project outside the organisation.
    expect(await createDatasetLimit(theirs, PAYROLL_IDENTITY, KNOWN, finance)).toBe("no-group");
    const crossed = { ...actor(), projectId: globex.production.id };
    expect(await createDatasetLimit(crossed, PAYROLL_IDENTITY, KNOWN, finance)).toBe("exists");
    expect(await readDatasetLimits(globex.production.id)).toEqual([]);
    expect(await createDatasetLimit(actor(), PAYROLL_IDENTITY, KNOWN, finance)).toBe("exists");
    expect(await runs(dev)).toBe(false);
  });

  it("puts every change in the audit log once, with the project", async () => {
    await db.delete(auditEvents).where(eq(auditEvents.organizationId, acme.organizationId));
    const board = await group();
    const limit = await limitPayroll();
    await grantDataset(actor(), limit, board);
    await grantDataset(actor(), limit, board);
    await revokeDatasetGrant(actor(), limit, finance);
    await deleteGroup(actor(), board);
    await removeDatasetLimit(actor(), limit);
    await removeDatasetLimit(actor(), limit);
    const events = await db
      .select()
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.organizationId, acme.organizationId),
          like(auditEvents.action, "dataset.%"),
        ),
      )
      .orderBy(auditEvents.createdAt);
    expect(events.map((event) => event.action)).toEqual([
      "dataset.limit_granted",
      "dataset.limit_granted",
      "dataset.limit_grant_revoked",
      "dataset.limit_removed",
    ]);
    for (const event of events)
      expect(event).toMatchObject({
        projectId: acme.production.id,
        targetId: "payroll",
        actorUserId: acme.ownerId,
      });
    const [deleted] = await db
      .select()
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.organizationId, acme.organizationId),
          eq(auditEvents.action, "member_group.deleted"),
        ),
      );
    expect(deleted!.metadata).toMatchObject({ datasets: ["payroll"] });
  });
});
