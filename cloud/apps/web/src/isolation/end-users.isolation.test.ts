import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/db";
import {
  embedAnalyses,
  embedJwtIssuers,
  embedMessageUsage,
  embedOidcClients,
  embedPermissionSets,
  embedThreads,
  gatewayCredentials,
  tenantMcpGrants,
} from "@/db/schema";
import { listEndUsers } from "@/lib/embed-access/end-users";
import { purgeIsolationRows, seedOrganisation, type SeededOrganisation } from "./fixtures";

let acme: SeededOrganisation;
const now = new Date();
const day = (daysAgo: number) =>
  new Date(now.getTime() - daysAgo * 86_400_000).toISOString().slice(0, 10);
const hoursAgo = (hours: number) => new Date(now.getTime() - hours * 3_600_000);

async function thread(
  projectId: string,
  tenantKey: string,
  subject: string,
  lastActivityAt: Date,
  deleted = false,
) {
  await db.insert(embedThreads).values({
    projectId,
    tenantKey,
    ownerSubject: subject,
    title: "Chat",
    lastActivityAt,
    ...(deleted ? { deletedAt: new Date() } : {}),
  });
}

async function dashboard(projectId: string, tenantKey: string, subject: string, updatedAt: Date) {
  await db.insert(embedAnalyses).values({
    projectId,
    tenantKey,
    ownerSubject: subject,
    title: "Dashboard",
    document: { version: 1, title: "Dashboard", tiles: [], filters: [] },
    updatedAt,
  });
}

async function messages(
  projectId: string,
  tenantKey: string,
  subject: string,
  daysAgo: number,
  count: number,
) {
  await db
    .insert(embedMessageUsage)
    .values({ projectId, tenantKey, ownerSubject: subject, day: day(daysAgo), count });
}

/** One project's customer sign-in (issuer, OIDC client, permission set), made once. */
const signIns = new Map<string, Promise<{ oidcClientId: string; permissionSetId: string }>>();
function signInFor(projectId: string, ownerId: string) {
  let found = signIns.get(projectId);
  if (!found) {
    found = (async () => {
      const credentialId = randomUUID();
      await db.insert(gatewayCredentials).values({
        id: credentialId,
        projectId,
        createdByUserId: ownerId,
        label: "Sign-in issuer",
        managedBy: "jwt-issuer",
        hashedToken: randomUUID(),
        tokenPrefix: "hqgw_",
        expiresAt: new Date("2099-01-01T00:00:00Z"),
      });
      const [issuer] = await db
        .insert(embedJwtIssuers)
        .values({
          projectId,
          credentialId,
          issuer: `https://login.example/${randomUUID()}/`,
          audience: "hypequery",
          jwksUri: "https://login.example/jwks",
          algorithms: ["RS256"],
          tenantClaim: "org_id",
        })
        .returning({ id: embedJwtIssuers.id });
      const [oidc] = await db
        .insert(embedOidcClients)
        .values({
          projectId,
          jwtIssuerId: issuer!.id,
          issuer: "https://login.example/",
          authorizationEndpoint: "https://login.example/authorize",
          tokenEndpoint: "https://login.example/token",
          jwksUri: "https://login.example/jwks",
          idTokenAlgorithms: ["RS256"],
          tokenEndpointAuthMethod: "client_secret_basic",
          clientId: randomUUID(),
          clientSecret: {
            keyProvider: "test",
            keyReference: null,
            encryptedDataKey: null,
            keyVersion: null,
            iv: "iv",
            ciphertext: "x",
          } as never,
          scopes: ["openid"],
        })
        .returning({ id: embedOidcClients.id });
      const [permission] = await db
        .insert(embedPermissionSets)
        .values({
          projectId,
          name: `viewer-${randomUUID().slice(0, 8)}`,
          label: "Viewer",
          datasets: {},
          limits: { messagesPerUserPerDay: 50, messagesPerTenantPerDay: 1_000 },
        })
        .returning({ id: embedPermissionSets.id });
      return { oidcClientId: oidc!.id, permissionSetId: permission!.id };
    })();
    signIns.set(projectId, found);
  }
  return found;
}

/** An MCP sign-in for one user, with the label their ID token gave. */
async function grant(
  projectId: string,
  ownerId: string,
  tenantKey: string,
  subject: string,
  label: string,
  revoked = false,
) {
  const { oidcClientId, permissionSetId } = await signInFor(projectId, ownerId);
  await db.insert(tenantMcpGrants).values({
    projectId,
    oidcClientId,
    issuer: "https://login.example/",
    subject,
    subjectLabel: label,
    tenantKey,
    permissionSetId,
    constraints: [],
    clientId: "hqmci_test",
    clientName: "Claude",
    authenticatedAt: hoursAgo(5),
    ...(revoked ? { revokedAt: new Date() } : {}),
  });
}

beforeAll(async () => {
  await purgeIsolationRows();
  acme = await seedOrganisation("end-users");
  const project = acme.production.id;
  // Northwind, in this project.
  await thread(project, "northwind", "alice", hoursAgo(1));
  await thread(project, "northwind", "alice", hoursAgo(2), true);
  await thread(project, "northwind", "bob", hoursAgo(48));
  await dashboard(project, "northwind", "alice", hoursAgo(3));
  await dashboard(project, "northwind", "carol", hoursAgo(30));
  await messages(project, "northwind", "alice", 0, 3);
  await messages(project, "northwind", "alice", 10, 5);
  await messages(project, "northwind", "alice", 40, 100);
  await grant(project, acme.ownerId, "northwind", "alice", "alice@northwind.example");
  await grant(project, acme.ownerId, "northwind", "erin", "erin@northwind.example", true);
  // Another customer in the same project, and the same customer ID in a sibling project.
  await thread(project, "globex", "mallory", hoursAgo(1));
  await messages(project, "globex", "mallory", 0, 9);
  await thread(acme.staging.id, "northwind", "eve", hoursAgo(1));
  await grant(acme.staging.id, acme.ownerId, "northwind", "eve", "eve@northwind.example");
});

afterAll(async () => {
  await purgeIsolationRows();
});

describe("a customer's users (real Postgres)", () => {
  it("lists only this customer's users in this project, with what they've done", async () => {
    const users = await listEndUsers(acme.production.id, "northwind", now);
    expect(users.map((user) => user.subject).sort()).toEqual(["alice", "bob", "carol", "erin"]);
    const alice = users.find((user) => user.subject === "alice")!;
    expect(alice).toMatchObject({
      label: "alice@northwind.example",
      // The deleted chat isn't counted, nor messages from over 30 days ago.
      chats: 1,
      dashboards: 1,
      messagesToday: 3,
      messagesLast30Days: 8,
      mcpConnections: 1,
    });
    // An ended MCP connection still shows the user, but not as connected.
    expect(users.find((user) => user.subject === "erin")).toMatchObject({
      label: "erin@northwind.example",
      mcpConnections: 0,
      chats: 0,
    });
  });

  it("orders users by when they were last active, newest first", async () => {
    const users = await listEndUsers(acme.production.id, "northwind", now);
    // Alice used a message today; Erin signed in 5 hours ago; Carol saved 30 hours ago; Bob chatted 2 days ago.
    expect(users.map((user) => user.subject)).toEqual(["alice", "erin", "carol", "bob"]);
  });

  it("returns nobody for a customer with no activity", async () => {
    expect(await listEndUsers(acme.production.id, "initech", now)).toEqual([]);
  });
});
