import { inArray } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { TEST_PUBLIC_KEY, signLicense } from "@/lib/entitlements/license.fixtures";

vi.mock("@/lib/entitlements/license-public-keys", () => ({
  get LICENSE_PUBLIC_KEYS() {
    return [TEST_PUBLIC_KEY];
  },
}));

/**
 * `HYPEQUERY_ALLOWED_ORG_CREATORS` against the real Better Auth and database,
 * on a self-hosted instance with passwords and no mail. Each test loads the
 * app afresh, because the environment is read once.
 */
const origin = "http://localhost:3000";
const run = crypto.randomUUID().slice(0, 8);
const address = (name: string) => `iso-creators-${name}-${run}@example.test`;
const slug = (name: string) => `iso-creators-${name}-${run}`;
const createdUsers: string[] = [];
const createdSlugs: string[] = [];

async function load(limit?: { creators: string; licenceEnds?: string }) {
  vi.stubEnv("HYPEQUERY_CLOUD_REGION", "");
  vi.stubEnv("AUTH_RESEND_KEY", "");
  vi.stubEnv("EMAIL_FROM", "");
  if (limit) {
    vi.stubEnv("HYPEQUERY_ALLOWED_ORG_CREATORS", limit.creators);
    vi.stubEnv("HYPEQUERY_EE_LICENSE_KEY", signLicense({ expiresAt: limit.licenceEnds }));
  }
  const [{ auth }, route, workspace, { db }, schema, { initStore }] = await Promise.all([
    import("@/auth"),
    import("@/app/api/auth/[...all]/route"),
    import("@/app/api/onboarding/workspace/route"),
    import("@/db"),
    import("@/db/schema"),
    import("@/lib/self-hosted/init-store"),
  ]);

  const post = (path: string, body: unknown, cookie = "") =>
    new Request(`${origin}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", origin, cookie },
      body: JSON.stringify(body),
    });

  /** Signs up with a password; the address is unproven unless `verified`. */
  async function account(name: string, { verified = true } = {}) {
    const email = address(name);
    createdUsers.push(email);
    const response = await route.POST(
      post("/api/auth/sign-up/email", { email, password: "a-long-enough-password", name }),
    );
    expect(response.status, await response.clone().text()).toBe(200);
    if (verified) {
      await db
        .update(schema.user)
        .set({ emailVerified: true })
        .where(inArray(schema.user.email, [email]));
    }
    const { user } = (await response.json()) as { user: { id: string } };
    const cookie = response.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; ");
    return { id: user.id, email, cookie };
  }

  /** Better Auth's own endpoint, called directly. */
  async function create(name: string, cookie: string, extra: object = {}) {
    createdSlugs.push(slug(name));
    const body = { name, slug: slug(name), ...extra };
    return (await route.POST(post("/api/auth/organization/create", body, cookie))).status;
  }

  /** Setup's first step. */
  async function setUp(name: string, cookie: string) {
    createdSlugs.push(slug(name));
    const response = await workspace.POST(
      post(
        "/api/onboarding/workspace",
        { organisation: { name: "Acme" }, project: { name: "Analytics" }, slug: slug(name) },
        cookie,
      ),
    );
    return { status: response.status, body: await response.json() };
  }

  return { auth, route, post, account, create, setUp, initStore };
}

describe("who may create an organisation", () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    const [{ db }, schema] = await Promise.all([import("@/db"), import("@/db/schema")]);
    await db.delete(schema.organization).where(inArray(schema.organization.slug, createdSlugs));
    await db.delete(schema.user).where(inArray(schema.user.email, createdUsers));
  });

  it("is anyone signed in when unset, verified or not, without a licence", async () => {
    const app = await load();
    const user = await app.account("open", { verified: false });
    expect(await app.create("open", user.cookie)).toBe(200);
    const other = await app.account("open-setup", { verified: false });
    expect((await app.setUp("open-setup", other.cookie)).status).toBe(200);
  });

  it("is only a listed address, in any case, on every way in", async () => {
    const app = await load({ creators: address("listed").toUpperCase() });
    const listed = await app.account("listed");
    expect((await app.setUp("listed", listed.cookie)).status).toBe(200);

    const other = await app.account("unlisted");
    expect(await app.create("unlisted", other.cookie)).toBe(403);
    // Naming someone who may, or having no session, is not a way round it.
    expect(await app.create("unlisted", other.cookie, { userId: listed.id })).toBe(403);
    expect(await app.create("unlisted", "", { userId: listed.id })).toBe(401);
    const refused = await app.setUp("unlisted", other.cookie);
    expect(refused.status).toBe(403);
    expect(refused.body.error).toContain("Ask whoever runs it");
    expect(await app.initStore.findOrganizationId(slug("unlisted"))).toBeNull();
  });

  it("refuses a listed address that was never verified", async () => {
    const app = await load({ creators: address("unproven") });
    const user = await app.account("unproven", { verified: false });
    expect(await app.create("unproven", user.cookie)).toBe(403);
  });

  it("stays limited after the licence has ended", async () => {
    const app = await load({
      creators: address("lapsed"),
      licenceEnds: "2020-01-01T00:00:00.000Z",
    });
    const user = await app.account("lapsed-other");
    expect(await app.create("lapsed-other", user.cookie)).toBe(403);
    const listed = await app.account("lapsed");
    expect(await app.create("lapsed", listed.cookie)).toBe(200);
  });

  it("lets headless init create one when nobody can, and an invited person join it", async () => {
    const app = await load({ creators: "none" });
    const email = address("init");
    createdUsers.push(email);
    createdSlugs.push(slug("init"));
    const password = "a-long-enough-password";
    const userId = await app.initStore.createUser({ email, name: "Admin", password });
    const organizationId = await app.initStore.createOrganization({
      name: "Init",
      slug: slug("init"),
      userId,
    });

    const signIn = await app.route.POST(app.post("/api/auth/sign-in/email", { email, password }));
    const owner = signIn.headers.getSetCookie()[0]!.split(";")[0]!;
    expect(await app.create("nobody", owner)).toBe(403);

    const guest = await app.account("guest", { verified: false });
    const invited = await app.route.POST(
      app.post(
        "/api/auth/organization/invite-member",
        { email: guest.email, role: "member", organizationId },
        owner,
      ),
    );
    expect(invited.status, await invited.clone().text()).toBe(200);
    const { id: invitationId } = (await invited.json()) as { id: string };
    const accepted = await app.route.POST(
      app.post("/api/auth/organization/accept-invitation", { invitationId }, guest.cookie),
    );
    expect(accepted.status, await accepted.clone().text()).toBe(200);
  });
});
