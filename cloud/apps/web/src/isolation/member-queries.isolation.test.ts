import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The dashboard assistant's member queries (`memberRunQuery`) run
 * through the gateway's member path as the member the route authenticated,
 * not by forwarding their cookie. The member's live access is re-checked on
 * every query, so another organisation's member (or a removed one) reaches
 * nothing, and a cookie or tenant header on the original request is ignored.
 * Real Postgres; the executor is stubbed.
 *
 * The draft replay moved to the same member path (`handleMemberExecuteRequest`)
 * but is not exercised here: its call is covered by replay-service.test.ts,
 * and as an operation by draft-evidence.isolation.test.ts.
 */

const mocks = vi.hoisted(() => ({ dispatchDatasetRequest: vi.fn() }));
vi.mock("@/lib/gateway/dataset-dispatch", () => ({
  dispatchDatasetRequest: mocks.dispatchDatasetRequest,
}));

import { db } from "@/db";
import { gatewayRequestLogs, member } from "@/db/schema";
import { memberRunQuery } from "@/lib/analyses/member-query";
import { addMember, purgeIsolationRows, seedOrganisation, seedUser } from "./fixtures";

let acme: Awaited<ReturnType<typeof seedOrganisation>>;
let globex: Awaited<ReturnType<typeof seedOrganisation>>;
let developer: string;

const original = () =>
  new Request("http://localhost:3000/api/assistant/answers", {
    method: "POST",
    // Neither is forwarded: the query runs as the member passed in.
    headers: { cookie: "better-auth.session_token=forged", "x-hypequery-tenant-id": "northwind" },
  });

function query(userId: string, target: typeof acme.production.target) {
  return memberRunQuery({ request: original(), member: { userId }, target })("orders", {
    measures: ["revenue"],
  });
}

function dispatched() {
  return mocks.dispatchDatasetRequest.mock.calls.map(([call]) => call) as {
    tenantId: string | undefined;
    projectId: string;
    principal: { subject: string; roles: string[] } | null;
  }[];
}

beforeAll(async () => {
  await purgeIsolationRows();
  acme = await seedOrganisation("member-queries");
  globex = await seedOrganisation("member-queries-globex");
  developer = await seedUser("member-queries-developer");
  await addMember(acme.organizationId, developer, "member");
});

afterAll(async () => {
  await purgeIsolationRows();
});

beforeEach(() => {
  mocks.dispatchDatasetRequest.mockReset();
  mocks.dispatchDatasetRequest.mockImplementation(async () =>
    Response.json({ data: [{ revenue: 7 }], meta: { rowCount: 1 } }),
  );
});

describe("member queries without the cookie (real Postgres)", () => {
  it("runs as the member on their own project, with their live role and no tenant", async () => {
    const outcome = await query(developer, acme.production.target);
    expect(outcome).toMatchObject({ ok: true, rows: [{ revenue: 7 }] });
    // Logged as the member's own session traffic, as from their browser.
    const [logged] = await db
      .select()
      .from(gatewayRequestLogs)
      .where(eq(gatewayRequestLogs.requestId, (outcome as { requestId: string }).requestId));
    expect(logged).toMatchObject({
      projectId: acme.production.id,
      actorKind: "session",
      actorId: developer,
      tenantId: null,
    });
    expect(dispatched()).toEqual([
      expect.objectContaining({
        projectId: acme.production.id,
        tenantId: undefined,
        principal: expect.objectContaining({ subject: developer, roles: ["member"] }),
      }),
    ]);
  });

  it("reaches nothing in another organisation's project", async () => {
    expect(await query(globex.ownerId, acme.production.target)).toMatchObject({
      ok: false,
      status: 404,
    });
    expect(await query(developer, globex.production.target)).toMatchObject({
      ok: false,
      status: 404,
    });
    expect(mocks.dispatchDatasetRequest).not.toHaveBeenCalled();
  });

  it("re-checks membership on every query: a removed member reaches nothing", async () => {
    const removed = await seedUser("member-queries-removed");
    await addMember(acme.organizationId, removed, "admin");
    expect(await query(removed, acme.production.target)).toMatchObject({ ok: true });
    await db
      .delete(member)
      .where(and(eq(member.organizationId, acme.organizationId), eq(member.userId, removed)));
    mocks.dispatchDatasetRequest.mockClear();
    expect(await query(removed, acme.production.target)).toMatchObject({
      ok: false,
      status: 404,
    });
    expect(mocks.dispatchDatasetRequest).not.toHaveBeenCalled();
  });
});
