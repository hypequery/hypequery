import { createHash, randomBytes, randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/db";
import { auditEvents, managementToken, member, projects } from "@/db/schema";
import {
  cloudDeploymentAuthenticator,
  cloudDeploymentSubmissionAuthorizer,
} from "@/lib/control-plane/access";
import {
  ManagementTokenRefusedError,
  authenticateManagementToken,
  createManagementToken,
} from "@/lib/management-tokens/store";
import { POST as cliToken } from "@/app/api/cli/token/route";
import { createCliAuthorizationCode } from "@/lib/cli-auth/store";
import { handleOperationRequest } from "@/lib/operations/http";
import { addMember, purgeIsolationRows, seedOrganisation, seedUser } from "./fixtures";

/**
 * Management tokens against a real, migrated Postgres. A token is
 * stored as a digest only, acts as its user with their live role narrowed by
 * its cap, stops on revocation, removal or expiry, and never reaches another
 * organisation.
 */

let a: Awaited<ReturnType<typeof seedOrganisation>>;
let b: Awaited<ReturnType<typeof seedOrganisation>>;
let developer: string;
let admin: string;
let onlyInB: string;

beforeAll(async () => {
  await purgeIsolationRows();
  a = await seedOrganisation("mt-a");
  b = await seedOrganisation("mt-b");
  developer = await seedUser("mt-developer");
  admin = await seedUser("mt-admin");
  await addMember(a.organizationId, developer, "member");
  await addMember(a.organizationId, admin, "admin");
  onlyInB = `only-b-${randomUUID().slice(0, 6)}`;
  await db.insert(projects).values({
    id: randomUUID(),
    organizationId: b.organizationId,
    slug: onlyInB,
    protocolName: `iso-mt-b:${onlyInB}`,
    name: onlyInB,
  });
});

afterAll(async () => {
  await purgeIsolationRows();
});

function v1(token: string, method: string, path: string, body?: unknown) {
  const url = new URL(`http://localhost:3000/v1/${path}`);
  return handleOperationRequest(
    new Request(url, {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    url.pathname.slice("/v1/".length).split("/"),
  );
}

async function code(response: Response) {
  if (response.ok) return response.status;
  return ((await response.json()) as { error: { code: string } }).error.code;
}

async function issue(
  userId: string,
  options: { capabilities?: string[]; projectId?: string; now?: Date; ttlMs?: number } = {},
) {
  return createManagementToken({
    userId,
    organizationId: a.organizationId,
    label: "isolation",
    createdVia: "cli",
    ...options,
  });
}

describe("management token storage", () => {
  it("stores only a digest and the display prefix, and audits the issue", async () => {
    const issued = await issue(developer);
    const [row] = await db.select().from(managementToken).where(eq(managementToken.id, issued.id));

    expect(row).toBeDefined();
    expect(JSON.stringify(row)).not.toContain(issued.token.slice("hqmt_v1_".length));
    expect(row!.hashedToken).toMatch(/^[0-9a-f]{64}$/);
    expect(row!.tokenPrefix).toBe(issued.tokenPrefix);

    const events = await db
      .select()
      .from(auditEvents)
      .where(and(eq(auditEvents.targetId, issued.id), eq(auditEvents.action, "api_key.created")));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      organizationId: a.organizationId,
      actorType: "user",
      actorUserId: developer,
      targetType: "management_token",
    });
    expect(events[0]!.metadata).toMatchObject({
      kind: "management",
      tokenPrefix: issued.tokenPrefix,
      // No cap: the member's own role, not an empty list.
      capabilities: null,
    });
    expect(JSON.stringify(events[0]!.metadata)).not.toContain(issued.token);
  });

  it("never issues above the holder's role, to a non-member, or for another organisation's project", async () => {
    await expect(issue(developer, { capabilities: ["credentials:manage"] })).rejects.toBeInstanceOf(
      ManagementTokenRefusedError,
    );
    await expect(issue(b.ownerId)).rejects.toBeInstanceOf(ManagementTokenRefusedError);
    const [foreign] = await db
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.slug, onlyInB));
    await expect(issue(developer, { projectId: foreign!.id })).rejects.toBeInstanceOf(
      ManagementTokenRefusedError,
    );
  });
});

describe("management tokens on /v1", () => {
  it("acts as its user: lists their own tokens and marks the one in use", async () => {
    const issued = await issue(developer);
    const response = await v1(issued.token, "GET", "org/management-tokens");

    expect(response.status).toBe(200);
    const { tokens } = (await response.json()) as {
      tokens: { id: string; current: boolean; tokenPrefix: string }[];
    };
    expect(tokens.find((token) => token.id === issued.id)).toMatchObject({ current: true });
    expect(JSON.stringify(tokens)).not.toContain(issued.token);
    const [row] = await db
      .select({ lastUsedAt: managementToken.lastUsedAt })
      .from(managementToken)
      .where(eq(managementToken.id, issued.id));
    expect(row!.lastUsedAt).not.toBeNull();
  });

  it("applies the cap intersected with the live role, so a demotion lands on the next call", async () => {
    const uncapped = await issue(admin);
    const capped = await issue(admin, { capabilities: ["workspace:view"] });

    expect(await code(await v1(uncapped.token, "GET", "projects/billing/deploy-keys"))).toBe(200);
    expect(await code(await v1(capped.token, "GET", "projects/billing/deploy-keys"))).toBe(
      "FORBIDDEN",
    );
    expect(await code(await v1(capped.token, "GET", "org/management-tokens"))).toBe(200);

    await db
      .update(member)
      .set({ role: "member" })
      .where(and(eq(member.organizationId, a.organizationId), eq(member.userId, admin)));
    expect(await code(await v1(uncapped.token, "GET", "projects/billing/deploy-keys"))).toBe(
      "FORBIDDEN",
    );
    await db
      .update(member)
      .set({ role: "admin" })
      .where(and(eq(member.organizationId, a.organizationId), eq(member.userId, admin)));
  });

  it("stops working when its user leaves the organisation", async () => {
    const leaver = await seedUser("mt-leaver");
    await addMember(a.organizationId, leaver, "member");
    const issued = await issue(leaver);
    expect(await code(await v1(issued.token, "GET", "org/management-tokens"))).toBe(200);

    await db
      .delete(member)
      .where(and(eq(member.organizationId, a.organizationId), eq(member.userId, leaver)));

    expect(await code(await v1(issued.token, "GET", "org/management-tokens"))).toBe(
      "UNAUTHENTICATED",
    );
    expect(await authenticateManagementToken(issued.token)).toBeNull();
  });

  it("stops working once revoked, audited once, and can't be revoked twice", async () => {
    const issued = await issue(developer);
    const other = await issue(developer);

    expect(
      await code(
        await v1(other.token, "DELETE", `org/management-tokens/${issued.id}?confirm=true`),
      ),
    ).toBe(200);
    expect(await code(await v1(issued.token, "GET", "org/management-tokens"))).toBe(
      "UNAUTHENTICATED",
    );
    expect(
      await code(
        await v1(other.token, "DELETE", `org/management-tokens/${issued.id}?confirm=true`),
      ),
    ).toBe("MANAGEMENT_TOKEN_NOT_FOUND");
    const revoked = await db
      .select()
      .from(auditEvents)
      .where(and(eq(auditEvents.targetId, issued.id), eq(auditEvents.action, "api_key.revoked")));
    expect(revoked).toHaveLength(1);
  });

  it("can't revoke another member's token", async () => {
    const theirs = await issue(admin);
    const mine = await issue(developer);

    expect(
      await code(await v1(mine.token, "DELETE", `org/management-tokens/${theirs.id}?confirm=true`)),
    ).toBe("MANAGEMENT_TOKEN_NOT_FOUND");
    expect(await code(await v1(theirs.token, "GET", "org/management-tokens"))).toBe(200);
  });

  it("refuses an expired token", async () => {
    const issued = await issue(developer, {
      now: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000),
      ttlMs: 24 * 60 * 60 * 1000,
    });

    expect(await code(await v1(issued.token, "GET", "org/management-tokens"))).toBe(
      "UNAUTHENTICATED",
    );
  });

  it("never reaches another organisation's projects, even for a member of both", async () => {
    await addMember(b.organizationId, developer, "member");
    const issued = await issue(developer);

    expect(await code(await v1(issued.token, "GET", `projects/${onlyInB}/releases`))).toBe(
      "PROJECT_NOT_FOUND",
    );
  });

  it("keeps a project-limited token to its project", async () => {
    const [billing] = await db
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.organizationId, a.organizationId), eq(projects.slug, "billing")));
    const [analytics] = await db
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.organizationId, a.organizationId), eq(projects.slug, "analytics")));
    const issued = await issue(admin, { projectId: analytics!.id });

    expect(await code(await v1(issued.token, "GET", "projects/billing/deploy-keys"))).toBe(
      "PROJECT_NOT_FOUND",
    );
    expect(billing).toBeDefined();
  });
});

describe("management tokens on the deployment protocol", () => {
  it("authorizes deploys to its organisation's projects only, with the live role", async () => {
    const issued = await issue(developer);
    const principal = await cloudDeploymentAuthenticator.authenticate({ token: issued.token });
    expect(principal).toMatchObject({ kind: "management-token", userId: developer });

    expect(
      await cloudDeploymentSubmissionAuthorizer.authorize({
        principal: principal!,
        target: a.other.target,
      } as never),
    ).toBe(true);
    expect(
      await cloudDeploymentSubmissionAuthorizer.authorize({
        principal: principal!,
        target: b.other.target,
      } as never),
    ).toBe(false);
  });

  it("refuses a deploy when the cap leaves out publishing", async () => {
    const issued = await issue(developer, { capabilities: ["workspace:view"] });
    const principal = await cloudDeploymentAuthenticator.authenticate({ token: issued.token });

    expect(
      await cloudDeploymentSubmissionAuthorizer.authorize({
        principal: principal!,
        target: a.other.target,
      } as never),
    ).toBe(false);
  });

  it("keeps a project-limited token to its project", async () => {
    const issued = await issue(developer, { projectId: a.other.id });
    const principal = await cloudDeploymentAuthenticator.authenticate({ token: issued.token });
    const submit = (target: typeof a.other.target) =>
      cloudDeploymentSubmissionAuthorizer.authorize({ principal: principal!, target } as never);

    expect(await submit(a.other.target)).toBe(true);
    expect(await submit(a.production.target)).toBe(false);
  });

  it("stops deploying once its user is demoted below publishing", async () => {
    const demoted = await seedUser("mt-demoted");
    await addMember(a.organizationId, demoted, "member");
    const issued = await issue(demoted);
    const principal = await cloudDeploymentAuthenticator.authenticate({ token: issued.token });
    const submit = () =>
      cloudDeploymentSubmissionAuthorizer.authorize({
        principal: principal!,
        target: a.other.target,
      } as never);
    expect(await submit()).toBe(true);

    await db
      .update(member)
      .set({ role: "analyst" })
      .where(and(eq(member.organizationId, a.organizationId), eq(member.userId, demoted)));

    expect(await submit()).toBe(false);
  });
});

describe("CLI sign-in", () => {
  type Exchange = (body: Record<string, unknown>) => Promise<Response>;
  async function signIn(
    userId: string,
    extra: Record<string, unknown> = {},
    approved: {
      managementToken?: boolean;
      exchange?: (exchange: Exchange) => Promise<Response>;
    } = {},
  ) {
    const verifier = randomBytes(32).toString("base64url");
    const redirectUri = "http://127.0.0.1:49152/callback";
    const authorization = await createCliAuthorizationCode({
      projectId: a.other.id,
      userId,
      codeChallenge: createHash("sha256").update(verifier).digest("base64url"),
      redirectUri,
      managementToken: approved.managementToken,
    });
    const exchange = (body: Record<string, unknown>) =>
      cliToken(
        new Request("http://localhost:3000/api/cli/token", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            grant_type: "authorization_code",
            code: authorization,
            code_verifier: verifier,
            redirect_uri: redirectUri,
            ...body,
          }),
        }),
      );
    if (approved.exchange) return approved.exchange(exchange);
    return cliToken(
      new Request("http://localhost:3000/api/cli/token", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          grant_type: "authorization_code",
          code: authorization,
          code_verifier: verifier,
          redirect_uri: redirectUri,
          ...extra,
        }),
      }),
    );
  }

  it("issues no management token for an approval that didn't name one, and the code still signs in", async () => {
    const before = await db
      .select({ id: managementToken.id })
      .from(managementToken)
      .where(eq(managementToken.userId, developer));

    const response = await signIn(
      developer,
      {},
      {
        exchange: async (exchange) => {
          const refused = await exchange({ management_token: true });
          expect(refused.status).toBe(400);
          expect(await refused.json()).toMatchObject({ error: "invalid_scope" });
          // Nothing was claimed or minted, so the same code exchanges without it.
          return exchange({});
        },
      },
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.access_token).toMatch(/^hqdp_v1_/);
    expect(body).not.toHaveProperty("management_token");
    const after = await db
      .select({ id: managementToken.id })
      .from(managementToken)
      .where(eq(managementToken.userId, developer));
    expect(after).toHaveLength(before.length);
  });

  it("replaces the user's earlier CLI sign-in token, leaving other users' and other limits' alone", async () => {
    const signInWithToken = async (userId: string) => {
      const response = await signIn(userId, { management_token: true }, { managementToken: true });
      expect(response.status).toBe(200);
      return ((await response.json()) as { management_token: string }).management_token;
    };
    const first = await signInWithToken(developer);
    const limited = await issue(developer, { projectId: a.other.id });
    const someoneElse = await signInWithToken(admin);
    const second = await signInWithToken(developer);

    expect(await code(await v1(first, "GET", "org/management-tokens"))).toBe("UNAUTHENTICATED");
    expect(await code(await v1(second, "GET", "org/management-tokens"))).toBe(200);
    expect(await code(await v1(someoneElse, "GET", "org/management-tokens"))).toBe(200);
    expect(await code(await v1(limited.token, "GET", "projects/billing/releases"))).toBe(200);
  });

  it("issues no management token to a member demoted below CLI sign-in after approving", async () => {
    const demoted = await seedUser("mt-cli-demoted");
    await addMember(a.organizationId, demoted, "member");
    const membership = and(eq(member.organizationId, a.organizationId), eq(member.userId, demoted));
    const response = await signIn(
      demoted,
      { management_token: true },
      {
        managementToken: true,
        exchange: async (exchange) => {
          await db.update(member).set({ role: "analyst" }).where(membership);
          return exchange({ management_token: true });
        },
      },
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "invalid_scope" });
    const tokens = await db
      .select({ id: managementToken.id })
      .from(managementToken)
      .where(eq(managementToken.userId, demoted));
    expect(tokens).toHaveLength(0);
  });

  it("ends the deploy credential too when its member leaves or can no longer publish", async () => {
    const leaver = await seedUser("mt-cli-leaver");
    await addMember(a.organizationId, leaver, "member");
    const response = await signIn(leaver);
    expect(response.status).toBe(200);
    const { access_token: token } = (await response.json()) as { access_token: string };
    const submit = async () => {
      const principal = await cloudDeploymentAuthenticator.authenticate({ token });
      return cloudDeploymentSubmissionAuthorizer.authorize({
        principal: principal!,
        target: a.other.target,
      } as never);
    };
    const membership = and(eq(member.organizationId, a.organizationId), eq(member.userId, leaver));
    expect(await submit()).toBe(true);

    await db.update(member).set({ role: "analyst" }).where(membership);
    expect(await submit()).toBe(false);
    await db.update(member).set({ role: "member" }).where(membership);
    expect(await submit()).toBe(true);

    await db.delete(member).where(membership);
    expect(await submit()).toBe(false);
  });

  it("issues a Developer a deploy credential and a management token for the project they name", async () => {
    const verifier = randomBytes(32).toString("base64url");
    const redirectUri = "http://127.0.0.1:49152/callback";
    const authorization = await createCliAuthorizationCode({
      projectId: a.other.id,
      userId: developer,
      codeChallenge: createHash("sha256").update(verifier).digest("base64url"),
      redirectUri,
      managementToken: true,
    });

    const response = await cliToken(
      new Request("http://localhost:3000/api/cli/token", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          grant_type: "authorization_code",
          code: authorization,
          code_verifier: verifier,
          redirect_uri: redirectUri,
          management_token: true,
          project: "billing",
        }),
      }),
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.access_token).toMatch(/^hqdp_v1_/);
    expect(body).toMatchObject({ project: "billing", project_limited: true });
    const token = body.management_token as string;
    expect(token).toMatch(/^hqmt_v1_/);
    expect(await code(await v1(token, "GET", "projects/billing/releases"))).toBe(200);
  });
});
