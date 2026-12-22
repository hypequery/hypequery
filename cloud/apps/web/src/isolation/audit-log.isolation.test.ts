import { createHash, randomUUID } from "node:crypto";
import {
  prepareProtocolDeploymentBundleManifest,
  prepareProtocolDeploymentContract,
  prepareProtocolDeploymentReleaseEnvelope,
} from "@hypequery/protocol";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as authPost } from "@/app/api/auth/[...all]/route";
import { db } from "@/db";
import * as schema from "@/db/schema";
import {
  auditEvents,
  deploymentActivations,
  member,
  projectActivationEvents,
  projects,
} from "@/db/schema";
import { withAuditRequestActor } from "@/lib/audit/actor";
import { decodeAuditCursor, listAuditEvents } from "@/lib/audit/store";
import { resolveDeploymentTargetAccess } from "@/lib/control-plane/access";
import { persistRelease, postgresDeploymentActivationRegistry } from "@/lib/control-plane/postgres";
import { withVersionActivation } from "@/lib/control-plane/version-activation";
import {
  createDeploymentCredential,
  revokeDeploymentCredential,
  revokeDeploymentCredentialToken,
  revokePriorCliDeploymentCredentials,
} from "@/lib/deployment-credentials/store";
import { createGatewayCredential, revokeGatewayCredential } from "@/lib/gateway-credentials/store";
import { saveCustomerAccessMode } from "@/lib/customer-access/store";
import { createEmbedPermissionSet } from "@/lib/embed-access/store";
import {
  deleteEmbedJwtIssuer,
  readEmbedJwtIssuer,
  saveEmbedJwtIssuer,
} from "@/lib/embed-jwt/store";
import {
  addMember,
  contract,
  purgeIsolationRows,
  seedOrganisation,
  seedUser,
  type SeededProject,
  type SeededOrganisation,
} from "./fixtures";

/**
 * The audit log against a real migrated Postgres. Publish, rollback,
 * key and role changes each write one event in their own organization, the
 * event commits with the change, and no key material reaches it.
 */

const origin = "http://localhost:3000";
const login = betterAuth({
  baseURL: origin,
  secret: "isolation-suite-secret-not-for-production",
  database: drizzleAdapter(db, { provider: "pg", schema }),
  emailAndPassword: { enabled: true },
});

let acme: SeededOrganisation;
let globex: SeededOrganisation;
const signedUpUsers: string[] = [];

beforeAll(async () => {
  await purgeIsolationRows();
  acme = await seedOrganisation("audit-acme");
  globex = await seedOrganisation("audit-globex");
  // Start a real activation chain from an empty staging project.
  await db.update(projects).set({ currentRevision: null }).where(eq(projects.id, acme.staging.id));
  await db
    .delete(deploymentActivations)
    .where(eq(deploymentActivations.projectId, acme.staging.id));
});

afterAll(async () => {
  await purgeIsolationRows();
  for (const id of signedUpUsers) await db.delete(schema.user).where(eq(schema.user.id, id));
});

function eventsOf(organizationId: string) {
  return db.select().from(auditEvents).where(eq(auditEvents.organizationId, organizationId));
}

async function stored(project: SeededProject, table: string) {
  const prepared = prepareProtocolDeploymentContract(contract(table));
  const bytes = Buffer.from(`${prepared.canonical}\n`);
  const hash = (value: Uint8Array) => createHash("sha256").update(value).digest("hex");
  const manifest = prepareProtocolDeploymentBundleManifest({
    kind: "hypequery-deployment-bundle",
    version: 1,
    deployment: {
      path: "deployment.json",
      sha256: hash(bytes),
      byteLength: bytes.byteLength,
      identity: prepared.identity,
    },
    artifacts: [],
  });
  const release = prepareProtocolDeploymentReleaseEnvelope({
    kind: "hypequery-deployment-release",
    version: 1,
    bundleIdentity: manifest.identity,
    target: project.target,
  });
  const principal = { kind: "session" as const, userId: acme.ownerId };
  const access = await resolveDeploymentTargetAccess(principal, project.target);
  if (!access) throw new Error("Missing fixture access");
  const manifestBytes = Buffer.from(`${manifest.canonical}\n`);
  await persistRelease({
    access,
    principal,
    releaseIdentity: release.identity,
    releaseCanonical: release.canonical,
    release: release.release,
    source: "code",
    bundle: {
      identity: manifest.identity,
      manifest: manifest.manifest,
      contract: prepared.contract,
    },
    files: [
      { path: "bundle.json", bytes: manifestBytes },
      { path: "deployment.json", bytes },
    ].map(({ path, bytes }) => ({
      path,
      sha256: hash(bytes),
      byteLength: bytes.byteLength,
      contentsBase64: bytes.toString("base64"),
    })),
  });
  return release;
}

describe("publish and rollback", () => {
  it("record one event each, in the publishing organization only", async () => {
    const registry = postgresDeploymentActivationRegistry;
    const first = await stored(acme.staging, "audit_first");
    const second = await stored(acme.staging, "audit_second");

    const published = await withVersionActivation({ userId: acme.ownerId }, () =>
      registry.activate({
        target: acme.staging.target,
        releaseIdentity: first.identity,
        expectedRevision: null,
      }),
    );
    if (published.status !== "activated") throw new Error("First publish did not activate");
    const retried = await withVersionActivation({ userId: acme.ownerId }, () =>
      registry.activate({
        target: acme.staging.target,
        releaseIdentity: first.identity,
        expectedRevision: null,
      }),
    );
    expect(retried.status).toBe("already-active");

    // A deploy key acting for CI is recorded as a key, with its issuer.
    const key = await createDeploymentCredential({
      projectId: acme.staging.id,
      createdByUserId: acme.ownerId,
      label: "CI",
    });
    const viaKey = await withVersionActivation({ userId: acme.ownerId, credentialId: key.id }, () =>
      registry.activate({
        target: acme.staging.target,
        releaseIdentity: second.identity,
        expectedRevision: published.activation.revision,
      }),
    );
    if (viaKey.status !== "activated") throw new Error("Second publish did not activate");

    const rolledBack = await withVersionActivation(
      { userId: acme.ownerId, rollbackVersion: 1 },
      () =>
        registry.activate({
          target: acme.staging.target,
          releaseIdentity: first.identity,
          expectedRevision: viaKey.activation.revision,
        }),
    );
    expect(rolledBack.status).toBe("activated");

    // A conflicting activation changes nothing and records nothing.
    const stale = await withVersionActivation({ userId: acme.ownerId }, () =>
      registry.activate({
        target: acme.staging.target,
        releaseIdentity: second.identity,
        expectedRevision: published.activation.revision,
      }),
    );
    expect(stale.status).toBe("conflict");

    // Product activation is committed by the real publication statement. A
    // retry, later publication, rollback and stale conflict cannot create more.
    const activationRows = await db
      .select()
      .from(projectActivationEvents)
      .where(eq(projectActivationEvents.projectId, acme.staging.id));
    expect(activationRows).toHaveLength(1);
    expect(activationRows[0]).toMatchObject({
      milestone: "published_first_release",
      source: "publication",
      releaseIdentity: first.identity,
    });

    const releases = (await eventsOf(acme.organizationId))
      .filter((event) => event.action.startsWith("release."))
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    expect(releases.map((event) => [event.action, event.targetId, event.actorType])).toEqual([
      ["release.published", "v1", "user"],
      ["release.published", "v2", "api_key"],
      ["release.rolled_back", "v1", "user"],
    ]);
    expect(releases[1]).toMatchObject({ actorUserId: acme.ownerId, actorCredentialId: key.id });
    expect(releases[2]!.metadata).toMatchObject({
      version: 1,
      projectId: acme.staging.id,
      project: acme.staging.slug,
      releaseIdentity: first.identity,
      previousRevision: viaKey.activation.revision,
    });
    const projectIds = new Set(releases.map((event) => event.projectId));
    expect(projectIds.size).toBe(1);
    expect(projectIds.has(null)).toBe(false);

    expect(
      (await eventsOf(globex.organizationId)).filter((event) =>
        event.action.startsWith("release."),
      ),
    ).toEqual([]);
  });
});

describe("key changes", () => {
  it("record creation and the revocation that took effect, never the token", async () => {
    const actor = await seedUser("audit-admin");
    await addMember(acme.organizationId, actor, "admin");
    const credential = await createGatewayCredential({
      projectId: acme.production.id,
      createdByUserId: actor,
      label: "backend",
      roles: ["analyst"],
      scopes: [],
    });

    // Revoking from another organization's project does nothing.
    expect(
      await revokeGatewayCredential(globex.production.id, credential.id, {
        actor: { type: "user", userId: globex.ownerId },
      }),
    ).toBe(false);
    expect(
      await revokeGatewayCredential(acme.production.id, credential.id, {
        actor: { type: "user", userId: actor },
      }),
    ).toBe(true);
    // A second revocation is a no-op and leaves no second event.
    expect(
      await revokeGatewayCredential(acme.production.id, credential.id, {
        actor: { type: "user", userId: actor },
      }),
    ).toBe(false);

    const events = (await eventsOf(acme.organizationId)).filter(
      (event) => event.targetId === credential.id,
    );
    expect(events.map((event) => event.action).sort()).toEqual([
      "api_key.created",
      "api_key.revoked",
    ]);
    for (const event of events) {
      expect(event).toMatchObject({ actorType: "user", actorUserId: actor });
      expect(event.metadata).toMatchObject({
        label: "backend",
        tokenPrefix: credential.tokenPrefix,
      });
      expect(JSON.stringify(event)).not.toContain(credential.token);
    }
    expect(
      (await eventsOf(globex.organizationId)).some((event) => event.targetId === credential.id),
    ).toBe(false);

    const deployKey = await createDeploymentCredential({
      projectId: acme.other.id,
      createdByUserId: actor,
      label: "deploy",
    });
    expect(
      await revokeDeploymentCredential(acme.other.id, deployKey.id, {
        actor: { type: "user", userId: actor },
      }),
    ).toBe(true);
    const deployEvents = (await eventsOf(acme.organizationId)).filter(
      (event) => event.targetId === deployKey.id,
    );
    expect(deployEvents.map((event) => [event.action, event.metadata.kind]).sort()).toEqual([
      ["api_key.created", "deploy"],
      ["api_key.revoked", "deploy"],
    ]);
    for (const event of deployEvents) expect(JSON.stringify(event)).not.toContain(deployKey.token);
  });

  it("record CLI sign-out and the sign-ins a new login replaces as the user's own", async () => {
    const actor = await seedUser("audit-cli");
    await addMember(acme.organizationId, actor, "developer");
    const cli = (label: string) =>
      createDeploymentCredential({
        projectId: acme.production.id,
        createdByUserId: actor,
        label,
        kind: "cli",
      });
    const signedOut = await cli("cli sign-out");
    const replaced = await cli("cli replaced");

    expect(await revokeDeploymentCredentialToken(signedOut.token)).toBe(true);
    expect(await revokeDeploymentCredentialToken(signedOut.token)).toBe(false);
    await revokePriorCliDeploymentCredentials({
      projectId: acme.production.id,
      userId: actor,
    });

    const revocations = (await eventsOf(acme.organizationId)).filter(
      (event) =>
        event.action === "api_key.revoked" &&
        (event.targetId === signedOut.id || event.targetId === replaced.id),
    );
    expect(revocations.map((event) => event.targetId).sort()).toEqual(
      [signedOut.id, replaced.id].sort(),
    );
    for (const event of revocations) {
      expect(event).toMatchObject({ actorType: "user", actorUserId: actor });
      expect(event.metadata).toMatchObject({ kind: "cli" });
    }
  });

  it("record a deploy key revoking itself as the key, with its issuer", async () => {
    const issuer = await seedUser("audit-deploy-self-revoke");
    await addMember(acme.organizationId, issuer, "admin");
    const deployKey = await createDeploymentCredential({
      projectId: acme.production.id,
      createdByUserId: issuer,
      label: "ci deploy",
    });

    expect(await revokeDeploymentCredentialToken(deployKey.token)).toBe(true);

    const [revoked] = (await eventsOf(acme.organizationId)).filter(
      (event) => event.action === "api_key.revoked" && event.targetId === deployKey.id,
    );
    expect(revoked).toMatchObject({
      actorType: "api_key",
      actorUserId: issuer,
      actorCredentialId: deployKey.id,
    });
    expect(revoked?.metadata).toMatchObject({ kind: "deploy" });
  });
});

describe("role changes through Better Auth", () => {
  it("attribute the change to the signed-in Admin", async () => {
    const signUp = await login.handler(
      new Request(`${origin}/api/auth/sign-up/email`, {
        method: "POST",
        headers: { "content-type": "application/json", origin },
        body: JSON.stringify({
          name: "Audit admin",
          email: `iso-audit-${randomUUID()}@example.test`,
          password: "probe-password-123456",
        }),
      }),
    );
    expect(signUp.status).toBe(200);
    const adminId = ((await signUp.json()) as { user: { id: string } }).user.id;
    signedUpUsers.push(adminId);
    const cookie = signUp.headers.get("set-cookie")!.split(";")[0]!;
    await addMember(acme.organizationId, adminId, "owner");

    const developer = await seedUser("audit-developer");
    await addMember(acme.organizationId, developer, "member");
    const [developerMember] = await db
      .select({ id: member.id })
      .from(member)
      .where(and(eq(member.organizationId, acme.organizationId), eq(member.userId, developer)));

    const response = await authPost(
      new Request(`${origin}/api/auth/organization/update-member-role`, {
        method: "POST",
        headers: { cookie, origin, "content-type": "application/json" },
        body: JSON.stringify({
          memberId: developerMember!.id,
          role: "admin",
          organizationId: acme.organizationId,
        }),
      }),
    );
    expect(response.status).toBe(200);

    const [event] = (await eventsOf(acme.organizationId)).filter(
      (candidate) => candidate.action === "member.role_changed",
    );
    expect(event).toMatchObject({
      actorType: "user",
      actorUserId: adminId,
      targetType: "member",
      targetId: developerMember!.id,
      metadata: { userId: developer, previousRole: "member", role: "admin" },
    });
  });
});

describe("leaving an organization", () => {
  it("records the member's own departure, which fires no Better Auth hook", async () => {
    const email = `iso-audit-${randomUUID()}@example.test`;
    const signUp = await login.handler(
      new Request(`${origin}/api/auth/sign-up/email`, {
        method: "POST",
        headers: { "content-type": "application/json", origin },
        body: JSON.stringify({ name: "Audit leaver", email, password: "probe-password-123456" }),
      }),
    );
    expect(signUp.status).toBe(200);
    const leaverId = ((await signUp.json()) as { user: { id: string } }).user.id;
    signedUpUsers.push(leaverId);
    const cookie = signUp.headers.get("set-cookie")!.split(";")[0]!;
    await addMember(globex.organizationId, leaverId, "member");
    const [leaverMember] = await db
      .select({ id: member.id })
      .from(member)
      .where(and(eq(member.organizationId, globex.organizationId), eq(member.userId, leaverId)));

    const response = await authPost(
      new Request(`${origin}/api/auth/organization/leave`, {
        method: "POST",
        headers: { cookie, origin, "content-type": "application/json" },
        body: JSON.stringify({ organizationId: globex.organizationId }),
      }),
    );
    expect(response.status).toBe(200);

    const events = (await eventsOf(globex.organizationId)).filter(
      (candidate) => candidate.action === "member.left",
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      actorType: "user",
      actorUserId: leaverId,
      targetType: "member",
      targetId: leaverMember!.id,
      metadata: { userId: leaverId, email, role: "member" },
    });
  });
});

describe("reading the log", () => {
  it("lists only the organization's events, newest first, in pages", async () => {
    const all = await eventsOf(acme.organizationId);
    expect(all.length).toBeGreaterThan(3);
    const first = await listAuditEvents(acme.organizationId, { limit: 2 });
    expect(first.events).toHaveLength(2);
    expect(first.nextCursor).not.toBeNull();
    const seen = [...first.events];
    let cursor = first.nextCursor;
    while (cursor) {
      const page = await listAuditEvents(acme.organizationId, {
        limit: 2,
        cursor: decodeAuditCursor(cursor),
      });
      seen.push(...page.events);
      cursor = page.nextCursor;
    }
    expect(seen.map((event) => event.id).sort()).toEqual(all.map((event) => event.id).sort());
    const times = seen.map((event) => event.createdAt);
    expect([...times].sort().reverse()).toEqual(times);
    expect(seen.find((event) => event.actorUserId === acme.ownerId)?.actorName).toBe(acme.ownerId);

    const globexIds = new Set((await eventsOf(globex.organizationId)).map((event) => event.id));
    expect(seen.some((event) => globexIds.has(event.id))).toBe(false);
  });
});

// Security assessment 2026-12: trusting an identity provider is the power to
// sign in as any tenant, yet saving or swapping one left no trace, nor did
// changing how the app identifies its customers' users.
describe("customer access changes", () => {
  it("record saving and replacing a JWT issuer, and changing the access mode", async () => {
    const project = acme.production;
    const set = await createEmbedPermissionSet(project.id, {
      name: "audit-default",
      label: "Default",
      datasets: { orders: { dimensions: "*", measures: "*" } },
      starterPrompts: [],
      allowExport: false,
      showQuery: true,
      modelTier: "standard",
      limits: { messagesPerUserPerDay: 50, messagesPerTenantPerDay: 1_000 },
    });
    const issuer = {
      credentialId: null,
      roles: ["viewer"],
      scopes: ["datasets:read"],
      issuer: "https://acme.eu.auth0.com/",
      audience: "https://api.acme.example",
      jwksUri: "https://acme.eu.auth0.com/.well-known/jwks.json",
      algorithms: ["RS256"] as const,
      subjectClaim: "sub",
      tenantClaim: "org_id",
      permissionSetClaim: null,
      defaultPermissionSetId: set.id,
      constraintsClaim: null,
      maxTokenLifetimeSeconds: 3_600,
    };
    const created = await saveEmbedJwtIssuer(project.id, issuer as never, acme.ownerId);
    if (typeof created !== "object" || created === null) throw new Error("issuer not saved");
    await saveEmbedJwtIssuer(
      project.id,
      {
        ...issuer,
        jwksUri: "https://attacker.example/.well-known/jwks.json",
        expectedRevision: created.revision,
      } as never,
      acme.ownerId,
    );
    // The event commits with the write: a save that writes nothing records nothing.
    expect(
      await saveEmbedJwtIssuer(
        project.id,
        { ...issuer, expectedRevision: created.revision } as never,
        acme.ownerId,
      ),
    ).toBe("stale");
    expect(await saveEmbedJwtIssuer(project.id, issuer as never, acme.ownerId)).toBe("exists");
    await saveCustomerAccessMode(project.id, { mode: "jwt", userId: acme.ownerId });

    const events = (await eventsOf(acme.organizationId)).filter((event) =>
      event.action.startsWith("customer_access."),
    );
    const issuerEvents = events.filter(
      (event) => event.action === "customer_access.jwt_issuer_saved",
    );
    expect(issuerEvents).toHaveLength(2);
    const swapped = issuerEvents.find(
      (event) =>
        (event.metadata as Record<string, unknown>).jwksUri ===
        "https://attacker.example/.well-known/jwks.json",
    );
    expect(swapped?.metadata).toMatchObject({
      issuer: "https://acme.eu.auth0.com/",
      previousJwksUri: "https://acme.eu.auth0.com/.well-known/jwks.json",
      tenantClaim: "org_id",
    });
    expect(swapped).toMatchObject({ actorUserId: acme.ownerId, projectId: project.id });
    const mode = events.find((event) => event.action === "customer_access.mode_changed");
    expect(mode?.metadata).toMatchObject({ mode: "jwt" });
    expect(
      (await eventsOf(globex.organizationId)).some((event) =>
        event.action.startsWith("customer_access."),
      ),
    ).toBe(false);
  });

  // Review of the assessment branch: a re-save that widens the managed
  // credential, changes any claim or the lifetime, or comes through the
  // connector must say so in the event that commits with it.
  it("records what a re-save widens and replaces, and how the member acted", async () => {
    const project = acme.staging;
    const set = await createEmbedPermissionSet(project.id, {
      name: "audit-staging",
      label: "Default",
      datasets: { orders: { dimensions: "*", measures: "*" } },
      starterPrompts: [],
      allowExport: false,
      showQuery: true,
      modelTier: "standard",
      limits: { messagesPerUserPerDay: 50, messagesPerTenantPerDay: 1_000 },
    });
    const longHost = `${"a".repeat(230)}.evil-example.com`;
    const issuer = {
      credentialId: null,
      roles: ["viewer"],
      scopes: ["datasets:read"],
      issuer: "https://acme.eu.auth0.com/",
      audience: "https://api.acme.example",
      jwksUri: "https://acme.eu.auth0.com/.well-known/jwks.json",
      algorithms: ["RS256"] as const,
      subjectClaim: "sub",
      tenantClaim: "org_id",
      permissionSetClaim: null,
      defaultPermissionSetId: set.id,
      constraintsClaim: null,
      maxTokenLifetimeSeconds: 3_600,
    };
    const created = await saveEmbedJwtIssuer(project.id, issuer as never, acme.ownerId);
    if (typeof created !== "object" || created === null) throw new Error("issuer not saved");
    const grantId = randomUUID();
    await withAuditRequestActor(
      { userId: acme.ownerId, via: "connector", credentialId: grantId },
      () =>
        saveEmbedJwtIssuer(
          project.id,
          {
            ...issuer,
            roles: ["viewer", "admin"],
            scopes: ["datasets:read", "datasets:write"],
            audience: "https://other.acme.example",
            jwksUri: `https://${longHost}/jwks.json?key=not-for-the-log`,
            subjectClaim: "uid",
            tenantClaim: "team_id",
            permissionSetClaim: "hq_set",
            constraintsClaim: "hq_constraints",
            maxTokenLifetimeSeconds: 600,
            expectedRevision: created.revision,
          } as never,
          acme.ownerId,
        ),
    );

    const events = (await eventsOf(acme.organizationId)).filter(
      (event) =>
        event.projectId === project.id && event.action === "customer_access.jwt_issuer_saved",
    );
    expect(events).toHaveLength(2);
    const resaved = events.find((event) => event.actorCredentialId === grantId);
    expect(resaved?.metadata).toMatchObject({
      via: "connector",
      roles: ["viewer", "admin"],
      scopes: ["datasets:read", "datasets:write"],
      defaultPermissionSetId: set.id,
      maxLifetimeSeconds: 600,
      issuerHost: "acme.eu.auth0.com",
      tenantClaim: "team_id",
      previousTenantClaim: "org_id",
      jwksUriChanged: true,
      previousSubjectClaim: "sub",
      previousAudience: "https://api.acme.example",
      previousPermissionSetClaim: null,
      previousConstraintsClaim: null,
    });
    // The log keeps no query string, which can carry a key.
    expect(JSON.stringify(resaved?.metadata)).not.toContain("not-for-the-log");
    // A host longer than the log keeps for a value still shows its domain.
    const jwksHost = String((resaved?.metadata as Record<string, unknown>).jwksHost);
    expect(jwksHost).toMatch(/\.evil-example\.com$/);
    expect(longHost.endsWith(jwksHost.slice(1))).toBe(true);
    // The widened roles and scopes committed with the event.
    const [credential] = await db
      .select({ roles: schema.gatewayCredentials.roles, scopes: schema.gatewayCredentials.scopes })
      .from(schema.gatewayCredentials)
      .where(eq(schema.gatewayCredentials.id, created.credentialId));
    expect(credential).toEqual({
      roles: ["viewer", "admin"],
      scopes: ["datasets:read", "datasets:write"],
    });
  });

  // Review round two: the write, the credential change and the event are one
  // statement keyed on the write's own RETURNING, so a stale save can't apply
  // its roles or record an event, and a failed event undoes the write.
  it("applies nothing from a stale save, and undoes a save whose event fails", async () => {
    const project = acme.other;
    const set = await createEmbedPermissionSet(project.id, {
      name: "audit-other",
      label: "Default",
      datasets: { orders: { dimensions: "*", measures: "*" } },
      starterPrompts: [],
      allowExport: false,
      showQuery: true,
      modelTier: "standard",
      limits: { messagesPerUserPerDay: 50, messagesPerTenantPerDay: 1_000 },
    });
    const issuer = {
      credentialId: null,
      roles: ["viewer"],
      scopes: ["datasets:read"],
      issuer: "https://acme.eu.auth0.com/",
      audience: "https://api.acme.example",
      jwksUri: "https://acme.eu.auth0.com/.well-known/jwks.json",
      algorithms: ["RS256"] as const,
      subjectClaim: "sub",
      tenantClaim: "org_id",
      permissionSetClaim: null,
      defaultPermissionSetId: set.id,
      constraintsClaim: null,
      maxTokenLifetimeSeconds: 3_600,
    };
    const created = await saveEmbedJwtIssuer(project.id, issuer as never, acme.ownerId);
    if (typeof created !== "object" || created === null) throw new Error("issuer not saved");
    const credential = () =>
      db
        .select({ roles: schema.gatewayCredentials.roles })
        .from(schema.gatewayCredentials)
        .where(eq(schema.gatewayCredentials.id, created.credentialId))
        .then((rows) => rows[0]?.roles);
    const savedEvents = async () =>
      (await eventsOf(acme.organizationId)).filter(
        (event) =>
          event.projectId === project.id && event.action === "customer_access.jwt_issuer_saved",
      ).length;

    // The winner moves the revision on; a save that read the old one is stale.
    await saveEmbedJwtIssuer(
      project.id,
      { ...issuer, expectedRevision: created.revision } as never,
      acme.ownerId,
    );
    const before = await savedEvents();
    expect(
      await saveEmbedJwtIssuer(
        project.id,
        { ...issuer, roles: ["viewer", "admin"], expectedRevision: created.revision } as never,
        acme.ownerId,
      ),
    ).toBe("stale");
    expect(await credential()).toEqual(["viewer"]);
    expect(await savedEvents()).toBe(before);

    // An event that can't be written takes the issuer write with it.
    await db.execute(sql`
      CREATE OR REPLACE FUNCTION audit_test_refuse() RETURNS trigger AS $$
      BEGIN
        IF NEW.metadata_json->>'issuer' = 'https://refused.example/' THEN
          RAISE EXCEPTION 'audit refused';
        END IF;
        RETURN NEW;
      END $$ LANGUAGE plpgsql`);
    await db.execute(sql`
      CREATE TRIGGER audit_test_refuse BEFORE INSERT ON audit_event
      FOR EACH ROW EXECUTE FUNCTION audit_test_refuse()`);
    try {
      const current = await readEmbedJwtIssuer(project.id);
      await expect(
        saveEmbedJwtIssuer(
          project.id,
          {
            ...issuer,
            issuer: "https://refused.example/",
            roles: ["viewer", "admin"],
            expectedRevision: current!.revision,
          } as never,
          acme.ownerId,
        ),
      ).rejects.toThrow();
      expect((await readEmbedJwtIssuer(project.id))?.issuer).toBe("https://acme.eu.auth0.com/");
      expect(await credential()).toEqual(["viewer"]);
    } finally {
      await db.execute(sql`DROP TRIGGER IF EXISTS audit_test_refuse ON audit_event`);
      await db.execute(sql`DROP FUNCTION IF EXISTS audit_test_refuse()`);
    }

    // Removing the issuer is recorded, with how the member acted.
    const grantId = randomUUID();
    await withAuditRequestActor(
      { userId: acme.ownerId, via: "connector", credentialId: grantId },
      () => deleteEmbedJwtIssuer(project.id, acme.ownerId),
    );
    const removed = (await eventsOf(acme.organizationId)).find(
      (event) =>
        event.projectId === project.id && event.action === "customer_access.jwt_issuer_removed",
    );
    expect(removed).toMatchObject({ actorCredentialId: grantId });
    expect(removed?.metadata).toMatchObject({
      issuer: "https://acme.eu.auth0.com/",
      jwksUri: "https://acme.eu.auth0.com/.well-known/jwks.json",
      via: "connector",
    });
  });

  it("records a new credential under the same mode, and orders concurrent changes as they landed", async () => {
    const project = acme.other;
    const [first, second] = await Promise.all(
      ["mode-key-1", "mode-key-2"].map((label) =>
        createGatewayCredential({
          projectId: project.id,
          createdByUserId: acme.ownerId,
          label,
          roles: [],
          scopes: [],
          tenantAuthority: { kind: "trusted-server" },
        }),
      ),
    );
    await saveCustomerAccessMode(project.id, {
      mode: "backend",
      userId: acme.ownerId,
      credentialId: first!.id,
    });
    await saveCustomerAccessMode(project.id, {
      mode: "backend",
      userId: acme.ownerId,
      credentialId: second!.id,
    });
    // Newest last, in the database's own order (microseconds), not Date ties.
    const modeEvents = async () =>
      (await listAuditEvents(acme.organizationId, { limit: 100 })).events
        .filter(
          (event) =>
            event.projectId === project.id && event.action === "customer_access.mode_changed",
        )
        .reverse();
    expect((await modeEvents()).at(-1)?.metadata).toMatchObject({
      mode: "backend",
      previousMode: "backend",
      credentialId: second!.id,
      previousCredentialId: first!.id,
    });

    // Changes racing each other are serialised: the newest event is the mode that stays.
    const modes = [
      "jwt",
      "minted",
      "backend",
      "internal",
      "jwt",
      "minted",
      "backend",
      "internal",
    ] as const;
    await Promise.all(
      modes.map((mode) => saveCustomerAccessMode(project.id, { mode, userId: acme.ownerId })),
    );
    const [settings] = await db
      .select({ mode: schema.embedSettings.accessMode })
      .from(schema.embedSettings)
      .where(eq(schema.embedSettings.projectId, project.id));
    expect((await modeEvents()).at(-1)?.metadata).toMatchObject({ mode: settings!.mode });
  });

  it("records a mode change only when the mode changes, with the one it replaced", async () => {
    const project = acme.staging;
    await saveCustomerAccessMode(project.id, { mode: "jwt", userId: acme.ownerId });
    await saveCustomerAccessMode(project.id, { mode: "jwt", userId: acme.ownerId });
    await withAuditRequestActor(
      { userId: acme.ownerId, via: "management-token", credentialId: "token-id" },
      () => saveCustomerAccessMode(project.id, { mode: "backend", userId: acme.ownerId }),
    );
    const modes = (await eventsOf(acme.organizationId)).filter(
      (event) => event.projectId === project.id && event.action === "customer_access.mode_changed",
    );
    expect(modes.map((event) => event.metadata)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ mode: "jwt", previousMode: null }),
        expect.objectContaining({ mode: "backend", previousMode: "jwt", via: "management-token" }),
      ]),
    );
    expect(modes).toHaveLength(2);
    expect(modes.find((event) => event.metadata.mode === "backend")?.actorCredentialId).toBe(
      "token-id",
    );
  });
});

// Review final round: events stamped when written carry microseconds, which a
// millisecond cursor skipped when they shared a page boundary's millisecond.
describe("paging events written within one millisecond", () => {
  it("sees every event, one page at a time", async () => {
    const ids = [randomUUID(), randomUUID(), randomUUID()];
    for (const [index, id] of ids.entries()) {
      await db.execute(sql`
        INSERT INTO audit_event (id, organization_id, actor_type, action, target_type, metadata_json, created_at)
        VALUES (${id}, ${globex.organizationId}, 'system', 'connection.saved', 'project', '{}'::jsonb,
          ${`2026-12-07 10:00:00.12340${index + 1}+00`}::timestamptz)`);
    }
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: Awaited<ReturnType<typeof listAuditEvents>> = await listAuditEvents(
        globex.organizationId,
        { limit: 1, cursor: decodeAuditCursor(cursor) },
      );
      seen.push(...page.events.map((event) => event.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(ids.every((id) => seen.includes(id))).toBe(true);
    expect(new Set(seen).size).toBe(seen.length);
  });
});
