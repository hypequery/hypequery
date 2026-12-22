import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Analysts keep dashboards (decision 0022 §5: `chat:ask`), against a real
 * Postgres: they create, open, edit, run, share, copy and delete their own,
 * and can't change anyone else's or the project's theme. The role suite
 * covers each route's gate; this covers the whole round trip, so a gate
 * added elsewhere can't quietly break an Analyst's dashboards.
 */

const ORIGIN = "http://localhost:3000";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  getFullOrganization: vi.fn(),
  dispatchDatasetRequest: vi.fn(),
}));

vi.mock("@/auth", () => ({
  auth: {
    api: { getSession: mocks.getSession, getFullOrganization: mocks.getFullOrganization },
  },
}));
vi.mock("@/lib/gateway/dataset-dispatch", () => ({
  dispatchDatasetRequest: mocks.dispatchDatasetRequest,
}));

import { DELETE, GET, POST, PUT } from "@/app/api/dashboards/[[...path]]/route";
import { db } from "@/db";
import { organization } from "@/db/schema";
import {
  addMember,
  purgeIsolationRows,
  seedOrganisation,
  seedUser,
  type SeededOrganisation,
} from "./fixtures";

let acme: SeededOrganisation;
let analystId: string;
let otherAnalystId: string;

const DOCUMENT = {
  version: 1,
  title: "My revenue",
  tiles: [
    {
      id: "t1",
      title: "Revenue",
      dataset: "orders",
      query: { measures: ["revenue"] },
      chart: { type: "kpi" },
    },
  ],
  filters: [],
};

beforeAll(async () => {
  mocks.getSession.mockImplementation(async ({ headers }: { headers: Headers }) => {
    const userId = headers.get("x-iso-user");
    if (!userId) return null;
    return {
      user: { id: userId, email: `${userId}@isolation.test`, name: userId, emailVerified: true },
      session: { id: `session-${userId}`, userId, activeOrganizationId: acme.organizationId },
    };
  });
  mocks.getFullOrganization.mockImplementation(async ({ headers }: { headers: Headers }) => {
    if (!headers.get("x-iso-user")) return null;
    const [row] = await db
      .select()
      .from(organization)
      .where(eq(organization.id, acme.organizationId))
      .limit(1);
    return row ? { ...row, members: [], invitations: [], teams: [] } : null;
  });

  await purgeIsolationRows();
  acme = await seedOrganisation("analyst-dashboards");
  analystId = await seedUser("analyst");
  otherAnalystId = await seedUser("analyst-2");
  await addMember(acme.organizationId, analystId, "analyst");
  await addMember(acme.organizationId, otherAnalystId, "analyst");
});

afterAll(async () => {
  await purgeIsolationRows();
});

beforeEach(() => {
  mocks.dispatchDatasetRequest.mockReset();
  mocks.dispatchDatasetRequest.mockImplementation(async () =>
    Response.json({ data: [{ revenue: 42 }] }),
  );
});

type Method = "GET" | "POST" | "PUT" | "DELETE";
/** The route answers every method with one handler, so the method is named. */
function call(
  method: Method,
  userId: string,
  path: readonly string[],
  body?: unknown,
): Promise<Response> {
  const handler = { GET, POST, PUT, DELETE }[method];
  return handler(
    new Request(`${ORIGIN}/api/dashboards/${path.join("/")}`, {
      method,
      headers: {
        origin: ORIGIN,
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
        cookie: `hypequery-project=${acme.production.id}`,
        "x-iso-user": userId,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    { params: Promise.resolve({ path: [...path] }) },
  );
}

async function ok(response: Response, status = 200) {
  const text = await response.text();
  expect(response.status, text).toBe(status);
  return text ? (JSON.parse(text) as Record<string, unknown>) : {};
}

describe("an Analyst's own dashboards (real Postgres)", () => {
  it("creates, opens, edits, runs, shares, copies and deletes a dashboard of their own", async () => {
    // Create.
    const created = (await ok(await call("POST", analystId, [], { document: DOCUMENT }), 201))
      .dashboard as { id: string; revision: number };
    const id = created.id;

    // It's in their list, and opens.
    const listed = (await ok(await call("GET", analystId, []))).dashboards as { id: string }[];
    expect(listed.map((dashboard) => dashboard.id)).toContain(id);
    const opened = (await ok(await call("GET", analystId, [id]))).dashboard as { revision: number };

    // Edit: rename it and add a tile.
    const edited = {
      ...DOCUMENT,
      title: "My revenue, by status",
      tiles: [
        ...DOCUMENT.tiles,
        {
          id: "t2",
          title: "By status",
          dataset: "orders",
          query: { measures: ["revenue"], dimensions: ["status"] },
          chart: { type: "bar", x: "status", y: ["revenue"] },
        },
      ],
    };
    const saved = (
      await ok(
        await call("PUT", analystId, [id], { document: edited, expectedRevision: opened.revision }),
      )
    ).dashboard as { revision: number; title: string };
    expect(saved).toMatchObject({ title: "My revenue, by status", revision: opened.revision + 1 });

    // A tile runs, as the Analyst.
    const ran = await call("POST", analystId, [id, "tiles", "t2", "query"], {});
    expect(ran.status, await ran.clone().text()).toBe(200);
    expect(mocks.dispatchDatasetRequest).toHaveBeenCalled();

    // Share it with the project, and stop.
    await ok(await call("POST", analystId, [id, "share"]));
    await ok(await call("DELETE", analystId, [id, "share"]));

    // Copy it, then delete the copy and the original.
    const copy = (await ok(await call("POST", analystId, [id, "duplicate"]), 201)).dashboard as {
      id: string;
    };
    await ok(await call("DELETE", analystId, [copy.id]), 204);
    await ok(await call("DELETE", analystId, [id]), 204);
  });

  it("can't change another member's dashboard, even a shared one, or the project's theme", async () => {
    const theirs = (await ok(await call("POST", otherAnalystId, [], { document: DOCUMENT }), 201))
      .dashboard as { id: string; revision: number };
    await ok(await call("POST", otherAnalystId, [theirs.id, "share"]));

    // Shared: the Analyst may open it and copy it, not edit or delete it.
    await ok(await call("GET", analystId, [theirs.id]));
    const edit = await call("PUT", analystId, [theirs.id], {
      document: { ...DOCUMENT, title: "Mine now" },
      expectedRevision: theirs.revision,
    });
    expect([403, 404]).toContain(edit.status);
    expect([403, 404]).toContain((await call("DELETE", analystId, [theirs.id])).status);
    const copy = (await ok(await call("POST", analystId, [theirs.id, "duplicate"]), 201))
      .dashboard as { id: string };
    await ok(await call("DELETE", analystId, [copy.id]), 204);

    // The theme is the editors' (`deployment:publish`).
    const theme = await call("PUT", analystId, ["theme"], {
      theme: { palette: "default" },
      expectedRevision: 0,
    });
    expect(theme.status).toBe(403);
  });
});
