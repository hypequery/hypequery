import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * End users' analyses against a real Postgres. Ownership, revision
 * guards and the version history are real; the gateway path runs with a real
 * minted token, tenant registry and permission set.
 */

vi.mock("@/auth", () => ({ auth: { api: { getSession: vi.fn(async () => null) } } }));

import { POST as mintRoute } from "@/app/api/gateway/[project]/embed/tokens/route";
import * as dashboardsRoute from "@/app/api/gateway/[project]/embed/dashboards/[[...path]]/route";
import type { AnalysisDocument } from "@/lib/analyses/document";
import {
  countAnalysesBrokenBy,
  createAnalysis,
  deleteAnalysis,
  listAnalyses,
  listAnalysisVersions,
  readAnalysis,
  listSharedAnalyses,
  readAnalysisVersion,
  readVisibleAnalysis,
  saveAnalysis,
  setAnalysisShared,
} from "@/lib/analyses/store";
import { createEmbedPermissionSet, createEmbedTenant } from "@/lib/embed-access/store";
import { createGatewayCredential } from "@/lib/gateway-credentials/store";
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

let acme: SeededOrganisation;
let globex: SeededOrganisation;
let key: string;

const owner = (subject = "user-17", tenantKey = "northwind") => ({
  projectId: acme.production.id,
  tenantKey,
  subject,
});

beforeAll(async () => {
  await purgeIsolationRows();
  acme = await seedOrganisation("acme");
  globex = await seedOrganisation("globex");
  key = (
    await createGatewayCredential({
      projectId: acme.production.id,
      createdByUserId: acme.ownerId,
      label: "embed",
      roles: ["analyst"],
      scopes: [],
    })
  ).token;
  await createEmbedTenant(acme.production.id, {
    tenantKey: "northwind",
    displayName: "Northwind",
    enabled: true,
  });
  await createEmbedPermissionSet(acme.production.id, {
    name: "shipper",
    label: "Shipper",
    datasets: { orders: { dimensions: "*", measures: "*" } },
    starterPrompts: [],
    allowExport: false,
    showQuery: true,
    modelTier: "standard",
    limits: { messagesPerUserPerDay: 50, messagesPerTenantPerDay: 1_000 },
  });
});

afterAll(async () => {
  await purgeIsolationRows();
});

describe("analyses store (real Postgres)", () => {
  it("writes the first version with the analysis, and each save with its version", async () => {
    const created = await createAnalysis(owner(), DOCUMENT, "assistant");
    expect(created.revision).toBe(1);
    const saved = await saveAnalysis(
      owner(),
      created.id,
      { ...DOCUMENT, title: "Renamed" },
      1,
      "user",
    );
    expect(saved).toMatchObject({ revision: 2, title: "Renamed" });
    expect(
      (await listAnalysisVersions(owner(), created.id)).map((v) => [v.revision, v.author]),
    ).toEqual([
      [2, "user"],
      [1, "assistant"],
    ]);
    expect((await readAnalysisVersion(owner(), created.id, 1))?.document.title).toBe(
      "Orders overview",
    );
  });

  it("refuses a save from a stale revision, leaving no orphan version", async () => {
    const created = await createAnalysis(owner(), DOCUMENT, "user");
    await saveAnalysis(owner(), created.id, DOCUMENT, 1, "user");
    expect(await saveAnalysis(owner(), created.id, DOCUMENT, 1, "assistant")).toBe("stale");
    expect(await listAnalysisVersions(owner(), created.id)).toHaveLength(2);
  });

  it("keeps the newest hundred versions of an analysis", async () => {
    const created = await createAnalysis(owner("pruner"), DOCUMENT, "user");
    for (let revision = 1; revision <= 105; revision++) {
      expect(await saveAnalysis(owner("pruner"), created.id, DOCUMENT, revision, "user")).not.toBe(
        "stale",
      );
    }
    const versions = await listAnalysisVersions(owner("pruner"), created.id);
    expect(versions).toHaveLength(100);
    expect(versions.at(-1)?.revision).toBe(7);
  });

  it("keeps each end user to their own analyses", async () => {
    const mine = await createAnalysis(owner("alice"), DOCUMENT, "user");
    for (const other of [
      owner("bob"),
      owner("alice", "contoso"),
      // A sibling project of the same organisation, then another organisation.
      { projectId: acme.staging.id, tenantKey: "northwind", subject: "alice" },
      { projectId: globex.production.id, tenantKey: "northwind", subject: "alice" },
    ]) {
      expect(await readAnalysis(other, mine.id)).toBeNull();
      expect(await saveAnalysis(other, mine.id, DOCUMENT, 1, "user")).toBeNull();
      expect(await deleteAnalysis(other, mine.id)).toBe(false);
      expect(await listAnalysisVersions(other, mine.id)).toEqual([]);
      expect(await readAnalysisVersion(other, mine.id, 1)).toBeNull();
      expect((await listAnalyses(other)).some((a) => a.id === mine.id)).toBe(false);
    }
    expect(await readAnalysis(owner("alice"), mine.id)).not.toBeNull();
  });
});

describe("sharing within a tenant (real Postgres)", () => {
  it("shows a shared analysis to the tenant, read-only, and to no one else", async () => {
    const shared = await createAnalysis(owner("owner-1"), DOCUMENT, "user");
    expect(await readVisibleAnalysis(owner("peer"), shared.id)).toBeNull();
    expect(await setAnalysisShared(owner("peer"), shared.id, true)).toBeNull();
    expect(await setAnalysisShared(owner("owner-1"), shared.id, true)).not.toBeNull();

    expect(await readVisibleAnalysis(owner("peer"), shared.id)).toMatchObject({ access: "viewer" });
    expect(await readVisibleAnalysis(owner("owner-1"), shared.id)).toMatchObject({
      access: "owner",
    });
    // Viewers can't change it.
    expect(await saveAnalysis(owner("peer"), shared.id, DOCUMENT, 1, "user")).toBeNull();
    expect(await deleteAnalysis(owner("peer"), shared.id)).toBe(false);
    expect(await listAnalysisVersions(owner("peer"), shared.id)).toEqual([]);
    expect(await readAnalysisVersion(owner("peer"), shared.id, 1)).toBeNull();
    // Another tenant or project never sees it.
    expect(await readVisibleAnalysis(owner("peer", "contoso"), shared.id)).toBeNull();
    expect(
      await readVisibleAnalysis(
        { projectId: globex.production.id, tenantKey: "northwind", subject: "peer" },
        shared.id,
      ),
    ).toBeNull();

    const listed = await listSharedAnalyses(owner("peer"));
    expect(listed.find((analysis) => analysis.id === shared.id)).toMatchObject({ mine: false });
    expect(JSON.stringify(listed)).not.toContain("owner-1");

    await setAnalysisShared(owner("owner-1"), shared.id, false);
    expect(await readVisibleAnalysis(owner("peer"), shared.id)).toBeNull();
  });

  it("keeps the first share time when an analysis is shared again, as dashboards do", async () => {
    const created = await createAnalysis(owner("owner-2"), DOCUMENT, "user");
    const first = (await setAnalysisShared(owner("owner-2"), created.id, true))!.sharedAt;
    const again = (await setAnalysisShared(owner("owner-2"), created.id, true))!.sharedAt;
    expect(again).toEqual(first);
  });
});

describe("who a publish affects (real Postgres)", () => {
  it("counts the analyses and end users a contract without a used measure would break", async () => {
    const before = await countAnalysesBrokenBy(acme.production.id, {
      datasets: [
        {
          name: "orders",
          endpoint: { path: "/orders" },
          dimensions: [],
          measures: [{ name: "revenue" }],
          filters: [],
          relationships: [],
        },
      ],
    } as never);
    expect(before.analyses).toBe(0);
    const without = await countAnalysesBrokenBy(acme.production.id, {
      datasets: [
        {
          name: "orders",
          endpoint: { path: "/orders" },
          dimensions: [],
          measures: [],
          filters: [],
          relationships: [],
        },
      ],
    } as never);
    expect(without.analyses).toBeGreaterThan(0);
    expect(without.endUsers).toBeGreaterThanOrEqual(2);
  });
});

describe("embed dashboards API (real Postgres)", () => {
  async function token(subject: string) {
    const response = await mintRoute(
      new Request("https://app.hypequery.test/embed/tokens", {
        method: "POST",
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        body: JSON.stringify({ subject, tenantId: "northwind", permissionSet: "shipper" }),
      }),
      { params: Promise.resolve({ project: acme.production.protocolName }) },
    );
    return ((await response.json()) as { token: string }).token;
  }

  function call(
    method: "GET" | "POST" | "PUT" | "DELETE",
    bearer: string,
    path: string[] = [],
    body?: unknown,
  ) {
    return dashboardsRoute[method](
      new Request("https://app.hypequery.test/embed/dashboards", {
        method,
        headers: { authorization: `Bearer ${bearer}` },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      { params: Promise.resolve({ project: acme.production.protocolName, path }) },
    );
  }

  it("creates and reads as the token's end user, and hides it from others", async () => {
    const carol = await token("carol");
    const created = await call("POST", carol, [], { document: DOCUMENT });
    expect(created.status).toBe(201);
    const { dashboard } = (await created.json()) as {
      dashboard: { id: string; brokenTiles: unknown[] };
    };
    expect(dashboard.brokenTiles).toEqual([]);

    expect((await call("GET", carol, [dashboard.id])).status).toBe(200);
    const dave = await token("dave");
    expect((await call("GET", dave, [dashboard.id])).status).toBe(404);
    expect((await call("DELETE", dave, [dashboard.id])).status).toBe(404);
  });

  it("refuses a tile on a dataset outside the permission set", async () => {
    const response = await call("POST", await token("carol"), [], {
      document: { ...DOCUMENT, tiles: [{ ...DOCUMENT.tiles[0]!, dataset: "invoices" }] },
    });
    expect(response.status).toBe(400);
  });

  it("refuses without a valid end-user token", async () => {
    expect((await call("GET", "hqemb_v1_not.a.token")).status).toBe(401);
  });
});
