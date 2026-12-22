import { and, eq, inArray, like } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * Device sign-in (RFC 8628) end to end against a real, migrated
 * Postgres and the app's Better Auth route: an existing member and a brand-new
 * email each sign a headless CLI in with one approval, and the CLI receives a
 * capped, user-bound management token that stops when the member leaves.
 */

const sent = vi.hoisted(() => ({ links: [] as string[] }));
vi.mock("resend", () => ({
  Resend: class {
    emails = {
      send: async ({ text }: { text: string }) => {
        sent.links.push(text.match(/https?:\/\/\S+/)![0]);
        return { data: { id: "isolation" }, error: null };
      },
    };
  },
}));

const origin = "http://localhost:3000";
const newEmail = `iso-device-new-${crypto.randomUUID()}@example.test`;
const deviceIds: string[] = [];

type Modules = {
  auth: typeof import("@/app/api/auth/[...all]/route");
  start: typeof import("@/app/api/cli/device/code/route");
  poll: typeof import("@/app/api/cli/device/token/route");
  approve: typeof import("@/app/api/cli/device/approve/route");
  db: typeof import("@/db").db;
  schema: typeof import("@/db/schema");
  fixtures: typeof import("./fixtures");
  operations: typeof import("@/lib/operations/http");
  hashDeviceCode: typeof import("@/lib/cli-auth/device-code").hashDeviceCode;
  store: typeof import("@/lib/cli-auth/device-store");
};
let m: Modules;
let a: Awaited<ReturnType<Modules["fixtures"]["seedOrganisation"]>>;

beforeAll(async () => {
  m = {
    auth: await import("@/app/api/auth/[...all]/route"),
    start: await import("@/app/api/cli/device/code/route"),
    poll: await import("@/app/api/cli/device/token/route"),
    approve: await import("@/app/api/cli/device/approve/route"),
    db: (await import("@/db")).db,
    schema: await import("@/db/schema"),
    fixtures: await import("./fixtures"),
    operations: await import("@/lib/operations/http"),
    hashDeviceCode: (await import("@/lib/cli-auth/device-code")).hashDeviceCode,
    store: await import("@/lib/cli-auth/device-store"),
  };
  await m.fixtures.purgeIsolationRows();
  a = await m.fixtures.seedOrganisation("device");
});

afterAll(async () => {
  if (!m) return;
  const { db, schema } = m;
  if (deviceIds.length > 0) {
    await db
      .delete(schema.cliDeviceAuthorization)
      .where(inArray(schema.cliDeviceAuthorization.id, deviceIds));
  }
  await db.delete(schema.organization).where(like(schema.organization.slug, "iso-device-new-%"));
  await db.delete(schema.user).where(eq(schema.user.email, newEmail));
  await db
    .delete(schema.gatewayRateBuckets)
    .where(like(schema.gatewayRateBuckets.key, "cli-device:%"));
  await m.fixtures.purgeIsolationRows();
});

type Started = {
  device_code: string;
  user_code: string;
  verification_uri: string;
  expires_in: number;
  interval: number;
};

async function startSignIn(body: Record<string, unknown> = {}): Promise<Started> {
  const response = await m.start.POST(
    new Request(`${origin}/api/cli/device/code`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.7" },
      body: JSON.stringify(body),
    }),
  );
  expect(response.status, await response.clone().text()).toBe(200);
  const started = (await response.json()) as Started;
  const [row] = await m.db
    .select({ id: m.schema.cliDeviceAuthorization.id })
    .from(m.schema.cliDeviceAuthorization)
    .where(
      eq(m.schema.cliDeviceAuthorization.hashedDeviceCode, m.hashDeviceCode(started.device_code)),
    );
  deviceIds.push(row!.id);
  return started;
}

async function pollToken(deviceCode: string) {
  // Each poll is as if the CLI waited out its interval.
  await m.db
    .update(m.schema.cliDeviceAuthorization)
    .set({ lastPolledAt: null })
    .where(eq(m.schema.cliDeviceAuthorization.hashedDeviceCode, m.hashDeviceCode(deviceCode)));
  const response = await m.poll.POST(
    new Request(`${origin}/api/cli/device/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        device_code: deviceCode,
      }).toString(),
    }),
  );
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

/** `organizationId` is the organisation the approval page showed; A's by default. */
function decide(
  cookie: string,
  userCode: string,
  decision: "approve" | "deny",
  organizationId: string = a.organizationId,
) {
  return m.approve.POST(
    new Request(`${origin}/api/cli/device/approve`, {
      method: "POST",
      headers: { "content-type": "application/json", origin, cookie },
      body: JSON.stringify({ userCode, organizationId, decision }),
    }),
  );
}

/** A real magic-link sign-in through Better Auth, as the approval page sends it. */
async function magicLinkSignIn(email: string, userCode: string) {
  sent.links.length = 0;
  const request = await m.auth.POST(
    new Request(`${origin}/api/auth/sign-in/magic-link`, {
      method: "POST",
      headers: { "content-type": "application/json", origin },
      body: JSON.stringify({
        email,
        callbackURL: `/cli/device?code=${userCode}`,
        newUserCallbackURL: `/onboarding/organisation?cli_device=${userCode}`,
      }),
    }),
  );
  expect(request.status, await request.clone().text()).toBe(200);
  expect(sent.links).toHaveLength(1);
  const verify = await m.auth.GET(new Request(sent.links[0]!));
  expect(verify.status).toBe(302);
  const session = verify.headers
    .getSetCookie()
    .find((cookie) => cookie.startsWith("better-auth.session_token="));
  expect(session).toBeDefined();
  return { cookie: session!.split(";")[0]!, location: verify.headers.get("location")! };
}

async function v1(token: string, path: string) {
  const url = new URL(`${origin}/v1/${path}`);
  const response = await m.operations.handleOperationRequest(
    new Request(url, { headers: { authorization: `Bearer ${token}` } }),
    path.split("/"),
  );
  if (response.ok) return response.status;
  return ((await response.json()) as { error: { code: string } }).error.code;
}

describe("device sign-in", () => {
  it("returns RFC 8628 codes and keeps the CLI polling until approval", async () => {
    const started = await startSignIn();
    expect(started.user_code).toMatch(/^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/);
    expect(started.device_code).toMatch(/^hqdc_v1_/);
    expect(started.verification_uri).toBe(`${origin}/cli/device`);
    // No pre-filled link: the member types the code (RFC 8628 §5.4).
    expect(started).not.toHaveProperty("verification_uri_complete");
    expect(started).toMatchObject({ expires_in: 600, interval: 5 });

    const [row] = await m.db
      .select()
      .from(m.schema.cliDeviceAuthorization)
      .where(eq(m.schema.cliDeviceAuthorization.id, deviceIds.at(-1)!));
    expect(JSON.stringify(row)).not.toContain(started.device_code.slice("hqdc_v1_".length));
    expect(JSON.stringify(row)).not.toContain(started.user_code.replace("-", ""));

    expect(await pollToken(started.device_code)).toMatchObject({
      status: 400,
      body: { error: "authorization_pending" },
    });
  });

  it("tells a CLI that polls faster than its interval to slow down", async () => {
    const started = await startSignIn();
    const poll = () =>
      m.poll.POST(
        new Request(`${origin}/api/cli/device/token`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            grant_type: "urn:ietf:params:oauth:grant-type:device_code",
            device_code: started.device_code,
          }),
        }),
      );
    expect(await (await poll()).json()).toMatchObject({ error: "authorization_pending" });
    expect(await (await poll()).json()).toMatchObject({ error: "slow_down", interval: 10 });
  });

  it("signs an existing member in with one approval and issues a capped management token", async () => {
    const developer = await seedDeveloper("device-developer");
    const started = await startSignIn({ capabilities: ["workspace:view"], project: "billing" });
    const { cookie, location } = await magicLinkSignIn(developer.email, started.user_code);
    // An existing account comes straight back to the approval.
    expect(location).toBe(`${origin}/cli/device?code=${started.user_code}`);
    // The member typed the code in lower case without the dash.
    const approved = await decide(
      cookie,
      started.user_code.replace("-", "").toLowerCase(),
      "approve",
    );
    expect(approved.status, await approved.clone().text()).toBe(200);

    const { status, body } = await pollToken(started.device_code);
    expect(status).toBe(200);
    expect(body).toMatchObject({
      token_type: "Bearer",
      organization_id: a.organizationId,
      project: "billing",
      project_limited: true,
      capabilities: ["workspace:view"],
      // The limited project's live target, as loopback sign-in returns it.
      deployment_endpoint: `${origin}/v1/deployments/submissions`,
      deployment_target: a.other.target,
    });
    const token = body.access_token as string;
    expect(token).toMatch(/^hqmt_v1_/);
    expect(body.management_token).toBe(token);

    const [issued] = await m.db
      .select()
      .from(m.schema.managementToken)
      .where(
        and(
          eq(m.schema.managementToken.userId, developer.id),
          eq(m.schema.managementToken.createdVia, "device"),
        ),
      );
    expect(issued).toMatchObject({
      capabilities: ["workspace:view"],
      projectId: a.other.id,
      label: "hypequery CLI device sign-in",
    });
    const [audit] = await m.db
      .select()
      .from(m.schema.auditEvents)
      .where(
        and(
          eq(m.schema.auditEvents.targetId, issued!.id),
          eq(m.schema.auditEvents.action, "api_key.created"),
        ),
      );
    expect(audit).toMatchObject({ actorUserId: developer.id, organizationId: a.organizationId });
    expect(audit!.metadata).toMatchObject({
      createdVia: "device",
      deviceSignInId: deviceIds.at(-1),
      capabilities: ["workspace:view"],
    });

    // The cap holds: reading works, a Developer's deploy-key list does not.
    expect(await v1(token, "org/management-tokens")).toBe(200);
    expect(await v1(token, "projects/billing/deploy-keys")).toBe("FORBIDDEN");

    // The device code is spent: a second poll gets nothing.
    expect(await pollToken(started.device_code)).toMatchObject({
      status: 400,
      body: { error: "invalid_grant" },
    });

    // Removing the member ends the token on its next call.
    await m.db
      .delete(m.schema.member)
      .where(
        and(
          eq(m.schema.member.organizationId, a.organizationId),
          eq(m.schema.member.userId, developer.id),
        ),
      );
    expect(await v1(token, "org/management-tokens")).toBe("UNAUTHENTICATED");
  });

  it("signs a new email up by magic link, returns it to the approval, and signs the CLI in", async () => {
    const started = await startSignIn();
    const { cookie, location } = await magicLinkSignIn(newEmail, started.user_code);
    // New accounts name their organisation first, then come back to this code.
    expect(location).toBe(`${origin}/onboarding/organisation?cli_device=${started.user_code}`);

    // No organisation yet: nothing to approve into.
    expect((await decide(cookie, started.user_code, "approve")).status).toBe(401);

    const slug = `iso-device-new-${crypto.randomUUID().slice(0, 8)}`;
    const created = await m.auth.POST(
      new Request(`${origin}/api/auth/organization/create`, {
        method: "POST",
        headers: { "content-type": "application/json", origin, cookie },
        body: JSON.stringify({ name: "New Co", slug }),
      }),
    );
    expect(created.status, await created.clone().text()).toBe(200);
    const organizationId = ((await created.json()) as { id: string }).id;
    const activated = await m.auth.POST(
      new Request(`${origin}/api/auth/organization/set-active`, {
        method: "POST",
        headers: { "content-type": "application/json", origin, cookie },
        body: JSON.stringify({ organizationId }),
      }),
    );
    expect(activated.status, await activated.clone().text()).toBe(200);

    // The page showed the new organisation; another one's ID is refused.
    expect((await decide(cookie, started.user_code, "approve")).status).toBe(409);
    const approved = await decide(cookie, started.user_code, "approve", organizationId);
    expect(approved.status, await approved.clone().text()).toBe(200);

    const { status, body } = await pollToken(started.device_code);
    expect(status).toBe(200);
    expect(body).toMatchObject({
      organization_id: organizationId,
      project: null,
      project_limited: false,
    });
    expect(body).not.toHaveProperty("deployment_target");
    expect(await v1(body.access_token as string, "org/management-tokens")).toBe(200);
  });

  it("can't approve a code twice", async () => {
    const owner = await ownerCookie();
    const started = await startSignIn();
    expect((await decide(owner, started.user_code, "approve")).status).toBe(200);
    const again = await decide(owner, started.user_code, "approve");
    expect(again.status).toBe(404);
  });

  it("lets the CLI poll again when a claimed approval's token was never minted", async () => {
    // Its own member, so the owner's lookup limit is left to the other tests.
    const developer = await seedDeveloper("device-restored");
    const started = await startSignIn();
    const { cookie } = await magicLinkSignIn(developer.email, started.user_code);
    expect((await decide(cookie, started.user_code, "approve")).status).toBe(200);

    // The claim landed but minting failed: without a restore the code is spent.
    const claim = await m.store.pollDeviceAuthorization({ deviceCode: started.device_code });
    expect(claim.kind).toBe("approved");
    expect(await pollToken(started.device_code)).toMatchObject({
      status: 400,
      body: { error: "invalid_grant" },
    });

    expect(await m.store.restoreDeviceApproval({ id: deviceIds.at(-1)! })).toBe(true);
    // Only a consumed row moves back.
    expect(await m.store.restoreDeviceApproval({ id: deviceIds.at(-1)! })).toBe(false);
    const { status, body } = await pollToken(started.device_code);
    expect(status).toBe(200);
    expect(body.access_token).toMatch(/^hqmt_v1_/);
  });

  it("can't approve an expired code, and the CLI is told it expired", async () => {
    const owner = await ownerCookie();
    const started = await startSignIn();
    await m.db
      .update(m.schema.cliDeviceAuthorization)
      .set({ expiresAt: new Date(Date.now() - 1_000) })
      .where(eq(m.schema.cliDeviceAuthorization.id, deviceIds.at(-1)!));

    expect((await decide(owner, started.user_code, "approve")).status).toBe(404);
    expect(await pollToken(started.device_code)).toMatchObject({
      status: 400,
      body: { error: "expired_token" },
    });
  });

  it("tells the CLI when the member denies it", async () => {
    const owner = await ownerCookie();
    const started = await startSignIn();
    expect((await decide(owner, started.user_code, "deny")).status).toBe(200);
    expect(await pollToken(started.device_code)).toMatchObject({
      status: 400,
      body: { error: "access_denied" },
    });
    expect((await decide(owner, started.user_code, "approve")).status).toBe(404);
  });

  it("refuses a cap above the approver's role", async () => {
    const developer = await seedDeveloper("device-capped");
    const { cookie } = await magicLinkSignIn(developer.email, "BCDF-GHJK");
    const started = await startSignIn({ capabilities: ["credentials:manage"] });

    const refused = await decide(cookie, started.user_code, "approve");
    expect(refused.status).toBe(403);
    expect(await pollToken(started.device_code)).toMatchObject({
      body: { error: "authorization_pending" },
    });
  });
});

/** An existing account that is a Developer in organisation A. */
async function seedDeveloper(name: string) {
  const id = await m.fixtures.seedUser(name);
  await m.fixtures.addMember(a.organizationId, id, "member");
  const [row] = await m.db
    .select({ email: m.schema.user.email })
    .from(m.schema.user)
    .where(eq(m.schema.user.id, id));
  return { id, email: row!.email };
}

let ownerSession: string | null = null;
/** A session for organisation A's owner, created directly like Better Auth does. */
async function ownerCookie() {
  if (ownerSession) return ownerSession;
  const [owner] = await m.db
    .select({ email: m.schema.user.email })
    .from(m.schema.user)
    .where(eq(m.schema.user.id, a.ownerId));
  const { cookie } = await magicLinkSignIn(owner!.email, "BCDF-GHJK");
  const activated = await m.auth.POST(
    new Request(`${origin}/api/auth/organization/set-active`, {
      method: "POST",
      headers: { "content-type": "application/json", origin, cookie },
      body: JSON.stringify({ organizationId: a.organizationId }),
    }),
  );
  expect(activated.status).toBe(200);
  ownerSession = cookie;
  return cookie;
}
