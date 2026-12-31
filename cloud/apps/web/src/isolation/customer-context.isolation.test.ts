import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Customer context notes stay per project and per tenant,
 * in storage and on the tenant `/mcp`, against a real Postgres.
 */

import { db } from "@/db";
import { gatewayRequestLogs } from "@/db/schema";
import { readActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import { createEmbedTenant, deleteEmbedTenant } from "@/lib/embed-access/store";
import type { McpPrincipalContext } from "@/lib/mcp/authorization";
import { getAuthorizedDiscoveryExecutor } from "@/lib/mcp/discovery-cache";
import { createTargetDataExecutor } from "@/lib/mcp/target-executor";
import {
  readCustomerContext,
  writeAllCustomersNote,
  writeTenantNote,
} from "@/lib/customer-context/store";
import { purgeIsolationRows, seedOrganisation, type SeededOrganisation } from "./fixtures";

let acme: SeededOrganisation;

beforeAll(async () => {
  await purgeIsolationRows();
  acme = await seedOrganisation("acme");
});

afterAll(async () => {
  await purgeIsolationRows();
});

describe("customer context (real Postgres)", () => {
  it("loads the project's note and only the caller's own tenant's note", async () => {
    const project = acme.production.id;
    const a = await createEmbedTenant(project, {
      tenantKey: "ctx-a",
      displayName: "A",
      enabled: true,
    });
    const b = await createEmbedTenant(project, {
      tenantKey: "ctx-b",
      displayName: "B",
      enabled: true,
    });
    await writeAllCustomersNote(project, "everyone");
    await writeTenantNote(project, a.id, "only A");
    await writeTenantNote(project, b.id, "only B");

    expect(await readCustomerContext({ projectId: project, tenantKey: "ctx-a" })).toEqual({
      allCustomers: "everyone",
      customer: "only A",
    });
    expect(await readCustomerContext({ projectId: project, tenantKey: "ctx-b" })).toEqual({
      allCustomers: "everyone",
      customer: "only B",
    });
    // Another project sees neither the note nor the tenant's.
    expect(await readCustomerContext({ projectId: acme.staging.id, tenantKey: "ctx-a" })).toEqual({
      allCustomers: null,
      customer: null,
    });
    // A tenant can't be written through another project.
    expect(await writeTenantNote(acme.staging.id, a.id, "hijack")).toBe(false);
  });

  it("deletes a tenant's note when it is removed", async () => {
    const project = acme.production.id;
    const tenant = await createEmbedTenant(project, {
      tenantKey: "ctx-gone",
      displayName: "Gone",
      enabled: true,
    });
    await writeTenantNote(project, tenant.id, "secret about gone");
    expect(await deleteEmbedTenant(project, tenant.id)).toBe(true);
    expect(await readCustomerContext({ projectId: project, tenantKey: "ctx-gone" })).toMatchObject({
      customer: null,
    });
    // Adding the key back starts without the old note.
    await createEmbedTenant(project, { tenantKey: "ctx-gone", displayName: "Gone", enabled: true });
    expect(await readCustomerContext({ projectId: project, tenantKey: "ctx-gone" })).toMatchObject({
      customer: null,
    });
  });
});

/** An end user of one tenant, as a verified token makes one; every one has the same grants. */
function endUserOf(projectId: string, tenantKey: string): McpPrincipalContext {
  return {
    principal: { subject: `end-user-${tenantKey}`, roles: [], scopes: [] },
    projectId,
    actor: { kind: "credential", credentialId: "embed-credential" },
    tenantId: tenantKey,
    endUser: {
      subject: `user-of-${tenantKey}`,
      permissionSetId: "permission-set",
      permission: {},
      constraints: [],
    },
  };
}

async function listFor(principal: McpPrincipalContext) {
  const snapshot = await readActiveDeploymentContract(acme.production.target);
  const executor = await createTargetDataExecutor({
    request: new Request("https://cloud.example/mcp"),
    target: acme.production.target,
    snapshot,
    principal,
    signal: new AbortController().signal,
  });
  return executor.callTool("list_datasets", {});
}

describe("customer context on the tenant /mcp (real Postgres)", () => {
  it("gives tenant A and tenant B only their own note, through one shared discovery cache", async () => {
    const project = acme.production.id;
    const a = await createEmbedTenant(project, {
      tenantKey: "mcp-a",
      displayName: "A",
      enabled: true,
    });
    const b = await createEmbedTenant(project, {
      tenantKey: "mcp-b",
      displayName: "B",
      enabled: true,
    });
    await writeAllCustomersNote(project, "Weeks start on Monday.");
    await writeTenantNote(project, a.id, "secret about A");
    await writeTenantNote(project, b.id, "secret about B");

    for (const [tenant, own, other] of [
      ["mcp-a", "secret about A", "secret about B"],
      ["mcp-b", "secret about B", "secret about A"],
      ["mcp-a", "secret about A", "secret about B"],
    ] as const) {
      const result = await listFor(endUserOf(project, tenant));
      expect(result.isError).toBeFalsy();
      expect((result.structuredContent as { customerContext?: string }).customerContext).toBe(
        `All customers:\nWeeks start on Monday.\n\nThis customer:\n${own}`,
      );
      expect(JSON.stringify(result)).not.toContain(other);
    }

    // Both tenants share one cached catalog, and it holds no note.
    const snapshot = (await readActiveDeploymentContract(acme.production.target))!;
    const generation = {
      activationRevision: snapshot.activationRevision,
      releaseIdentity: snapshot.releaseIdentity,
      deployment: snapshot.deployment,
    };
    const cachedA = getAuthorizedDiscoveryExecutor(generation, endUserOf(project, "mcp-a"));
    const cachedB = getAuthorizedDiscoveryExecutor(generation, endUserOf(project, "mcp-b"));
    expect(cachedA).toBe(cachedB);
    expect(JSON.stringify(await cachedA.callTool("list_datasets", {}))).not.toContain("secret");

    // The request history keeps no note.
    const logged = await db
      .select()
      .from(gatewayRequestLogs)
      .where(eq(gatewayRequestLogs.projectId, project));
    expect(JSON.stringify(logged)).not.toContain("secret about");
  });

  it("gives a removed tenant's key the all-customers note alone, and another project's nothing", async () => {
    const project = acme.production.id;
    const gone = await createEmbedTenant(project, {
      tenantKey: "mcp-gone",
      displayName: "Gone",
      enabled: true,
    });
    await writeAllCustomersNote(project, "Weeks start on Monday.");
    await writeTenantNote(project, gone.id, "secret about gone");
    expect(await deleteEmbedTenant(project, gone.id)).toBe(true);

    const result = await listFor(endUserOf(project, "mcp-gone"));
    expect((result.structuredContent as { customerContext?: string }).customerContext).toBe(
      "All customers:\nWeeks start on Monday.",
    );
    expect(JSON.stringify(result)).not.toContain("secret about gone");

    // A tenant key from another project's token reads that project's notes, not these.
    const elsewhere = await listFor(endUserOf(acme.staging.id, "mcp-a"));
    expect(elsewhere.structuredContent).not.toHaveProperty("customerContext");
  });

  it("gives nothing to a key naming a tenant by header, or when neither note exists", async () => {
    const project = acme.production.id;
    const keyWithTenantHeader: McpPrincipalContext = {
      principal: { subject: "key", roles: [], scopes: [] },
      projectId: project,
      actor: { kind: "credential", credentialId: "key" },
      tenantId: "mcp-a",
    };
    const result = await listFor(keyWithTenantHeader);
    expect(result.structuredContent).not.toHaveProperty("customerContext");
    expect(JSON.stringify(result)).not.toContain("secret");

    await writeAllCustomersNote(project, null);
    await createEmbedTenant(project, {
      tenantKey: "mcp-quiet",
      displayName: "Quiet",
      enabled: true,
    });
    const plain = await listFor(endUserOf(project, "mcp-quiet"));
    expect(plain.structuredContent).not.toHaveProperty("customerContext");
  });
});
