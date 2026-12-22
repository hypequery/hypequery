import { createHash } from "node:crypto";
import { readDraftLedgerStatus } from "@/lib/semantic-draft/evidence/ledger-store";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  prepareProtocolDeploymentBundleManifest,
  prepareProtocolDeploymentContract,
  prepareProtocolDeploymentReleaseEnvelope,
  type ProtocolDeploymentReleaseTarget,
} from "@hypequery/protocol";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * Track X (decision 0014 §8): after the split, every former environment is a
 * project of its own. Two sibling projects of one organisation must be as
 * separate as two organisations' projects: deployment credentials, releases,
 * gateway credentials, customer access and ownership never cross between
 * them. Everything here runs the production stores against a real migrated
 * Postgres.
 *
 * `production` and `staging` are the two sibling projects a split project
 * becomes; `globex` is another organisation.
 */

const telemetry = vi.hoisted(() => ({ publication: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/onboarding/store", () => ({ recordOnboardingPublication: telemetry.publication }));

import { db } from "@/db";
import { deploymentActivations, projects } from "@/db/schema";
import {
  cloudDeploymentAuthenticator,
  cloudDeploymentControlAuthorizer,
  cloudDeploymentSubmissionAuthorizer,
  resolveDeploymentTargetAccess,
  type CloudDeploymentPrincipal,
} from "@/lib/control-plane/access";
import { withDeploymentSubmissionGuard } from "@/lib/control-plane/deployment-guard";
import { storeDraftRelease, withDraftPromotion } from "@/lib/control-plane/drafts";
import {
  persistRelease,
  postgresDeploymentActivationRegistry,
  postgresDeploymentSubmissionStore,
} from "@/lib/control-plane/postgres";
import { createDeploymentCredential } from "@/lib/deployment-credentials/store";
import {
  createEmbedPermissionSet,
  createEmbedTenant,
  findEmbedTenant,
  isEmbedTenantEnabled,
  listEmbedPermissionSets,
  listEmbedTenants,
  readEmbedGrant,
  readEmbedPermissionSet,
} from "@/lib/embed-access/store";
import {
  EmbedJwtIssuerReferenceError,
  readEmbedJwtIssuer,
  readEmbedJwtIssuerForTarget,
  saveEmbedJwtIssuer,
} from "@/lib/embed-jwt/store";
import {
  authenticateGatewayCredential,
  createGatewayCredential,
  listGatewayCredentials,
  revokeGatewayCredential,
} from "@/lib/gateway-credentials/store";
import { authorizeMcpRequest } from "@/lib/mcp/authorization";
import { projectProtocolTarget } from "@/lib/projects/protocol-target";
import { buildChatBundle } from "@/lib/semantic-draft/publish/publish";
import {
  contract,
  purgeIsolationRows,
  seedOrganisation,
  type SeededOrganisation,
  type SeededProject,
} from "./fixtures";

let acme: SeededOrganisation;
let globex: SeededOrganisation;
let bundleDirectory: string;

beforeAll(async () => {
  await purgeIsolationRows();
  acme = await seedOrganisation("bound-acme");
  globex = await seedOrganisation("bound-globex");
  bundleDirectory = await mkdtemp(path.join(tmpdir(), "hq-project-boundaries-"));
});

afterAll(async () => {
  await purgeIsolationRows();
  await rm(bundleDirectory, { recursive: true, force: true });
});

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** A code release for a target, with the two files a CLI bundle carries. */
function codeRelease(target: ProtocolDeploymentReleaseTarget, table: string) {
  const prepared = prepareProtocolDeploymentContract(contract(table));
  const deploymentBytes = Buffer.from(`${prepared.canonical}\n`);
  const manifest = prepareProtocolDeploymentBundleManifest({
    kind: "hypequery-deployment-bundle",
    version: 1,
    deployment: {
      path: "deployment.json",
      sha256: sha256(deploymentBytes),
      byteLength: deploymentBytes.byteLength,
      identity: prepared.identity,
    },
    artifacts: [],
  });
  const manifestBytes = Buffer.from(`${manifest.canonical}\n`);
  const envelope = prepareProtocolDeploymentReleaseEnvelope({
    kind: "hypequery-deployment-release",
    version: 1,
    bundleIdentity: manifest.identity,
    target,
  });
  return {
    deploymentBytes,
    releaseIdentity: envelope.identity,
    releaseCanonical: envelope.canonical,
    release: envelope.release,
    bundle: {
      identity: manifest.identity,
      manifest: manifest.manifest,
      contract: prepared.contract,
    },
    files: [
      { path: "bundle.json", bytes: manifestBytes },
      { path: "deployment.json", bytes: deploymentBytes },
    ].map(({ path: filePath, bytes }) => ({
      path: filePath,
      sha256: sha256(bytes),
      byteLength: bytes.byteLength,
      contentsBase64: bytes.toString("base64"),
    })),
  };
}

type CodeRelease = ReturnType<typeof codeRelease>;

/** Submits a release the way the CLI intake does once it has verified the bundle. */
async function submit(principal: CloudDeploymentPrincipal, prepared: CodeRelease) {
  const directory = await mkdtemp(path.join(bundleDirectory, "bundle-"));
  await writeFile(path.join(directory, "deployment.json"), prepared.deploymentBytes);
  return postgresDeploymentSubmissionStore.accept({
    principal,
    release: prepared.release,
    releaseCanonical: prepared.releaseCanonical,
    releaseIdentity: prepared.releaseIdentity,
    bundle: { ...prepared.bundle, directory },
  });
}

const currentRevision = async (target: ProtocolDeploymentReleaseTarget) =>
  (await postgresDeploymentActivationRegistry.current(target))?.revision ?? null;

/** A current CLI's deploy: the live revision, and whether the user agreed to take over. */
async function deployAsCli(owner: string, prepared: CodeRelease, takeOwnership: boolean) {
  const guard = {
    expectedRevision: await currentRevision(prepared.release.target),
    replaceRestored: false,
    takeOwnership,
  };
  return withDeploymentSubmissionGuard(guard, () =>
    submit({ kind: "session", userId: owner }, prepared),
  );
}

async function ownerOf(project: SeededProject) {
  const [row] = await db
    .select({ managedBy: projects.managedBy, currentRevision: projects.currentRevision })
    .from(projects)
    .where(eq(projects.id, project.id));
  return row!;
}

/** The fixtures' activations are placeholders the registry would reject; start empty. */
async function startWithNothingLive(...seeded: SeededProject[]) {
  const ids = seeded.map((project) => project.id);
  await db.update(projects).set({ currentRevision: null }).where(inArray(projects.id, ids));
  await db.delete(deploymentActivations).where(inArray(deploymentActivations.projectId, ids));
}

describe("deployment credentials are bound to their own project", () => {
  it("authorize submission only in the project they were issued in, and never activation", async () => {
    const issued = await createDeploymentCredential({
      projectId: acme.production.id,
      createdByUserId: acme.ownerId,
      label: "ci",
    });
    const principal = await cloudDeploymentAuthenticator.authenticate({ token: issued.token });
    expect(principal).toMatchObject({ kind: "credential", projectId: acme.production.id });
    if (!principal) throw new Error("credential did not authenticate");

    const submitting = (target: ProtocolDeploymentReleaseTarget) =>
      cloudDeploymentSubmissionAuthorizer.authorize({
        principal,
        target,
        releaseIdentity: "0".repeat(64),
        bundleIdentity: "0".repeat(64),
      });
    const activating = (target: ProtocolDeploymentReleaseTarget) =>
      cloudDeploymentControlAuthorizer.authorize({ principal, action: "activate", target });

    expect(await submitting(acme.production.target)).toBe(true);
    // A deploy key goes live only by submitting; it never moves a pointer itself.
    expect(await activating(acme.production.target)).toBe(false);
    for (const elsewhere of [acme.staging, acme.other, globex.production]) {
      expect(await submitting(elsewhere.target)).toBe(false);
      expect(await activating(elsewhere.target)).toBe(false);
      expect(await resolveDeploymentTargetAccess(principal, elsewhere.target)).toBeUndefined();
    }
  });

  it("cannot store a release in a sibling project even past the authorizer", async () => {
    const issued = await createDeploymentCredential({
      projectId: acme.production.id,
      createdByUserId: acme.ownerId,
      label: "ci",
    });
    const principal = await cloudDeploymentAuthenticator.authenticate({ token: issued.token });
    if (!principal) throw new Error("credential did not authenticate");
    const before = await ownerOf(acme.staging);

    await expect(
      submit(principal, codeRelease(acme.staging.target, "boundary_sibling_submit")),
    ).rejects.toThrow("Authorized deployment target no longer exists.");
    expect(await ownerOf(acme.staging)).toEqual(before);
  });

  it("addresses nothing through a target with another environment token", async () => {
    const session = { kind: "session" as const, userId: acme.ownerId };
    expect(await resolveDeploymentTargetAccess(session, acme.production.target)).toBeDefined();
    for (const environment of ["staging", "development", "preview"]) {
      expect(
        await resolveDeploymentTargetAccess(session, {
          project: acme.production.protocolName,
          environment,
        }),
      ).toBeUndefined();
    }
  });
});

describe("releases stay in the project that stored them", () => {
  it("refuses to activate a sibling project's release", async () => {
    await startWithNothingLive(acme.other);
    const principal = { kind: "session" as const, userId: acme.ownerId };
    const access = await resolveDeploymentTargetAccess(principal, acme.production.target);
    if (!access) throw new Error("Missing fixture access");
    const prepared = codeRelease(acme.production.target, "boundary_stored_in_a");
    await persistRelease({ access, principal, source: "code", ...prepared });

    for (const elsewhere of [acme.staging, acme.other, globex.production]) {
      const before = await ownerOf(elsewhere);
      await expect(
        postgresDeploymentActivationRegistry.activate({
          target: elsewhere.target,
          releaseIdentity: prepared.releaseIdentity,
          expectedRevision: before.currentRevision,
        }),
      ).rejects.toMatchObject({ code: "HQ_DEPLOYMENT_ACTIVATION_TARGET_MISMATCH" });
      expect(await ownerOf(elsewhere)).toEqual(before);
    }
  });
});

describe("gateway credentials are bound to their own project", () => {
  it("authenticate and authorize MCP only in the project that issued them", async () => {
    const credential = await createGatewayCredential({
      projectId: acme.production.id,
      createdByUserId: acme.ownerId,
      label: "boundary",
      roles: ["analyst"],
      scopes: ["mcp:invoke"],
    });
    const bearer = () =>
      new Request("https://example.test/mcp", {
        method: "POST",
        headers: { authorization: `Bearer ${credential.token}` },
      });

    expect(
      await authenticateGatewayCredential(credential.token, acme.production.target),
    ).toMatchObject({ projectId: acme.production.id });
    expect(await authorizeMcpRequest(bearer(), acme.production.target)).toMatchObject({
      ok: true,
    });
    for (const elsewhere of [acme.staging, acme.other, globex.production]) {
      expect(await authenticateGatewayCredential(credential.token, elsewhere.target)).toBeNull();
      expect(await authorizeMcpRequest(bearer(), elsewhere.target)).toEqual({
        ok: false,
        reason: "invalid-credential",
      });
      expect((await listGatewayCredentials(elsewhere.id)).map((row) => row.id)).not.toContain(
        credential.id,
      );
      expect(await revokeGatewayCredential(elsewhere.id, credential.id)).toBe(false);
    }
    // Under another environment token, even its own project's name addresses nothing.
    expect(
      await authenticateGatewayCredential(credential.token, {
        project: acme.production.protocolName,
        environment: "staging",
      }),
    ).toBeNull();
    expect(
      await authenticateGatewayCredential(credential.token, acme.production.target),
    ).not.toBeNull();
  });
});

describe("customer access is per project", () => {
  const permissionSet = {
    name: "all-datasets",
    label: "All datasets",
    datasets: "*" as const,
    starterPrompts: [],
    allowExport: false,
    showQuery: true,
    modelTier: "standard" as const,
    limits: { messagesPerUserPerDay: 50, messagesPerTenantPerDay: 1_000 },
  };
  const issuer = (defaultPermissionSetId: string | null) => ({
    credentialId: null,
    roles: [],
    scopes: [],
    issuer: "https://acme.eu.auth0.com/",
    audience: "https://api.acme.example",
    jwksUri: "https://acme.eu.auth0.com/.well-known/jwks.json",
    algorithms: ["RS256" as const],
    subjectClaim: "sub",
    tenantClaim: "org_id",
    permissionSetClaim: null,
    defaultPermissionSetId,
    constraintsClaim: null,
    maxTokenLifetimeSeconds: 3_600,
  });

  it("hides one project's tenants, permission sets and JWT issuer from its siblings", async () => {
    const set = await createEmbedPermissionSet(acme.production.id, permissionSet);
    await createEmbedTenant(acme.production.id, {
      tenantKey: "northwind",
      displayName: "Northwind",
      enabled: true,
    });
    await saveEmbedJwtIssuer(acme.production.id, issuer(set.id), acme.ownerId);

    expect(await findEmbedTenant(acme.production.id, "northwind")).not.toBeNull();
    expect(await readEmbedGrant(acme.production.id, "northwind", set.id)).not.toBeNull();
    expect(await readEmbedJwtIssuerForTarget(acme.production.target)).not.toBeNull();

    for (const elsewhere of [acme.staging, acme.other, globex.production]) {
      expect((await listEmbedTenants(elsewhere.id)).map((row) => row.tenantKey)).not.toContain(
        "northwind",
      );
      expect(await findEmbedTenant(elsewhere.id, "northwind")).toBeNull();
      expect(await isEmbedTenantEnabled(elsewhere.id, "northwind")).toBe(false);
      expect((await listEmbedPermissionSets(elsewhere.id)).map((row) => row.id)).not.toContain(
        set.id,
      );
      expect(await readEmbedPermissionSet(elsewhere.id, set.id)).toBeNull();
      expect(await readEmbedGrant(elsewhere.id, "northwind", set.id)).toBeNull();
      expect(await readEmbedJwtIssuer(elsewhere.id)).toBeNull();
      expect(await readEmbedJwtIssuerForTarget(elsewhere.target)).toBeNull();
    }
  });

  it("refuses a sibling project's permission set as an issuer's default", async () => {
    const set = await createEmbedPermissionSet(acme.production.id, {
      ...permissionSet,
      name: "sibling-default",
    });

    await expect(
      saveEmbedJwtIssuer(acme.staging.id, issuer(set.id), acme.ownerId),
    ).rejects.toBeInstanceOf(EmbedJwtIssuerReferenceError);
    expect(await readEmbedJwtIssuer(acme.staging.id)).toBeNull();
  });

  it("lets a sibling project reuse a tenant key independently", async () => {
    await createEmbedTenant(acme.staging.id, {
      tenantKey: "contoso",
      displayName: "Contoso (staging)",
      enabled: false,
    });
    await createEmbedTenant(acme.other.id, {
      tenantKey: "contoso",
      displayName: "Contoso",
      enabled: true,
    });

    expect(await isEmbedTenantEnabled(acme.staging.id, "contoso")).toBe(false);
    expect(await isEmbedTenantEnabled(acme.other.id, "contoso")).toBe(true);
    const named = async (project: SeededProject) =>
      (await listEmbedTenants(project.id)).find((row) => row.tenantKey === "contoso")?.displayName;
    expect(await named(acme.staging)).toBe("Contoso (staging)");
    expect(await named(acme.other)).toBe("Contoso");
  });
});

describe("ownership is per project (decision 0020 §5)", () => {
  let owners: SeededOrganisation;

  beforeAll(async () => {
    owners = await seedOrganisation("bound-owners");
    await startWithNothingLive(owners.production, owners.staging, owners.other);
  });

  async function publishFromCloud(project: SeededProject, draftName: string) {
    const bundle = buildChatBundle(
      prepareProtocolDeploymentContract(contract(`${draftName}_orders`)).contract,
      project.target,
    );
    await storeDraftRelease({
      access: { projectId: project.id, organizationId: owners.organizationId },
      principal: { kind: "session", userId: owners.ownerId },
      releaseIdentity: bundle.releaseIdentity,
      releaseCanonical: bundle.releaseCanonical,
      release: bundle.release,
      bundle: bundle.bundle,
      files: bundle.files,
      source: "chat",
      draftName,
    });
    const draft = await db.query.deploymentDrafts.findFirst({
      where: (table, { and, eq: equals }) =>
        and(equals(table.projectId, project.id), equals(table.name, draftName)),
    });
    return withDraftPromotion(
      {
        draftId: draft!.id,
        baseRevision: draft!.baseRevision,
        readLedgerStatus: readDraftLedgerStatus,
      },
      () =>
        postgresDeploymentActivationRegistry.activate({
          target: project.target,
          releaseIdentity: draft!.latestReleaseIdentity!,
          expectedRevision: null,
        }),
    );
  }

  it("keeps one project's owner when its sibling publishes", async () => {
    expect((await publishFromCloud(owners.production, "cloud")).status).toBe("activated");
    expect((await ownerOf(owners.production)).managedBy).toBe("chat");
    expect((await ownerOf(owners.staging)).managedBy).toBeNull();
    const cloudRevision = (await ownerOf(owners.production)).currentRevision;

    // The sibling has no live app model, so code needs no takeover there.
    await expect(
      deployAsCli(owners.ownerId, codeRelease(owners.staging.target, "sibling_code"), false),
    ).resolves.toBe("accepted");
    expect((await ownerOf(owners.staging)).managedBy).toBe("code");
    expect(await ownerOf(owners.production)).toEqual({
      managedBy: "chat",
      currentRevision: cloudRevision,
    });
  });

  it("refuses code over a live app model without takeOwnership, and takes over only that project", async () => {
    const siblingBefore = await ownerOf(owners.staging);

    await expect(
      deployAsCli(owners.ownerId, codeRelease(owners.production.target, "takeover_code"), false),
    ).rejects.toThrow("--take-ownership");
    expect((await ownerOf(owners.production)).managedBy).toBe("chat");

    await expect(
      deployAsCli(owners.ownerId, codeRelease(owners.production.target, "takeover_code"), true),
    ).resolves.toBe("accepted");
    expect((await ownerOf(owners.production)).managedBy).toBe("code");
    expect(await ownerOf(owners.staging)).toEqual(siblingBefore);
    // The unrelated project never went live and owns nothing.
    expect(await ownerOf(owners.other)).toEqual({ managedBy: null, currentRevision: null });
  });

  it("never lets another organisation's project share a protocol target", async () => {
    expect(projectProtocolTarget(owners.production.protocolName)).toEqual(owners.production.target);
    expect(
      await resolveDeploymentTargetAccess(
        { kind: "session", userId: globex.ownerId },
        owners.production.target,
      ),
    ).toBeUndefined();
  });
});
