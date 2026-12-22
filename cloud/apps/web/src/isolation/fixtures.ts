import { createHash, randomUUID } from "node:crypto";
import {
  prepareProtocolDeploymentBundleManifest,
  prepareProtocolDeploymentContract,
  type ProtocolDeploymentReleaseTarget,
} from "@hypequery/protocol";
import { eq, like } from "drizzle-orm";
import { db } from "@/db";
import {
  assistantCreditEvents,
  deploymentActivations,
  deploymentBundles,
  deploymentReleases,
  embedChatUsage,
  member,
  organization,
  organizationExecutionMonths,
  projects,
  usageMeterEvents,
  user,
} from "@/db/schema";
import { projectProtocolTarget } from "@/lib/projects/protocol-target";

/**
 * Seeds the tenancy graph the isolation tests run across: organisations, their members,
 * and three sibling projects per organisation, each with one active release.
 *
 * Every row carries an `iso-` prefix and a per-run suffix, so a suite can
 * purge whatever an aborted run left behind without touching anything else in
 * the database.
 */

const PREFIX = "iso-";

/** One seeded project with its own serving state and active release. */
export interface SeededProject {
  /** The project ID. */
  readonly id: string;
  readonly slug: string;
  readonly protocolName: string;
  readonly endpointSlug: string;
  /** The protocol release target, with Core's fixed environment token. */
  readonly target: ProtocolDeploymentReleaseTarget;
  /** The project's current activation revision. */
  readonly revision: string;
  /** The dataset table in this project's contract; unique per project. */
  readonly table: string;
}

/**
 * One organisation with three sibling projects. `production` and `staging`
 * are the two projects a split former multi-environment project becomes
 * (decision 0014 §8); `other` is an unrelated project of the same organisation.
 */
export interface SeededOrganisation {
  readonly organizationId: string;
  readonly ownerId: string;
  readonly production: SeededProject;
  readonly staging: SeededProject;
  readonly other: SeededProject;
}

export function contract(table: string) {
  return {
    kind: "hypequery-deployment",
    version: 2,
    datasets: [
      {
        name: "orders",
        source: table,
        tenant: { kind: "not-required" },
        dimensions: [
          {
            name: "status",
            type: "string",
            source: { kind: "column", column: "status" },
            filterable: true,
            groupable: true,
          },
        ],
        measures: [{ name: "revenue", aggregation: "sum", field: "amount", filters: [] }],
        filters: [],
        relationships: [],
        endpoint: {
          access: { kind: "public" },
          tenant: { kind: "not-required" },
          path: "/api/analytics/datasets/orders/query",
        },
      },
    ],
  };
}

function hex() {
  return createHash("sha256").update(randomUUID()).digest("hex");
}

/** A release's deployment contract, given the project's unique table name. */
export type ContractFactory = (table: string) => unknown;

async function seedProject(input: {
  readonly organizationId: string;
  readonly protocolName: string;
  readonly slug: string;
  readonly endpointSlug: string;
  readonly userId: string;
  readonly contract: ContractFactory;
}): Promise<SeededProject> {
  const id = randomUUID();
  const table = `${input.protocolName.replace(/[^a-z0-9]/g, "_")}.orders`;
  const prepared = prepareProtocolDeploymentContract(input.contract(table) as never);
  const manifest = prepareProtocolDeploymentBundleManifest({
    kind: "hypequery-deployment-bundle",
    version: 1,
    deployment: {
      path: "deployment.json",
      sha256: createHash("sha256").update(prepared.bytes).digest("hex"),
      byteLength: prepared.bytes.byteLength,
      identity: prepared.identity,
    },
    artifacts: [],
  });
  const releaseIdentity = hex();
  const revision = hex();

  await db.insert(projects).values({
    id,
    organizationId: input.organizationId,
    slug: input.slug,
    protocolName: input.protocolName,
    endpointSlug: input.endpointSlug,
    name: input.slug,
  });
  await db
    .insert(deploymentBundles)
    .values({
      identity: manifest.identity,
      // Plain copies: the protocol returns frozen null-prototype records, and
      // what Postgres stores is their JSON either way.
      manifest: JSON.parse(JSON.stringify(manifest.manifest)),
      contract: JSON.parse(JSON.stringify(prepared.contract)),
    })
    .onConflictDoNothing();
  await db.insert(deploymentReleases).values({
    identity: releaseIdentity,
    bundleIdentity: manifest.identity,
    projectId: id,
    envelope: {} as never,
    canonical: "{}",
    createdByUserId: input.userId,
  });
  await db.insert(deploymentActivations).values({
    revision,
    projectId: id,
    releaseIdentity,
    activatedAt: new Date(),
  });
  await db.update(projects).set({ currentRevision: revision }).where(eq(projects.id, id));

  return Object.freeze({
    id,
    slug: input.slug,
    protocolName: input.protocolName,
    endpointSlug: input.endpointSlug,
    target: projectProtocolTarget(input.protocolName),
    revision,
    table,
  });
}

export async function seedUser(name: string): Promise<string> {
  const id = `${PREFIX}user-${name}-${randomUUID().slice(0, 8)}`;
  const now = new Date();
  await db.insert(user).values({
    id,
    name: id,
    email: `${id}@isolation.test`,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  });
  return id;
}

export async function addMember(organizationId: string, userId: string, role: string) {
  await db.insert(member).values({
    id: randomUUID(),
    organizationId,
    userId,
    role,
    createdAt: new Date(),
  });
}

export async function seedOrganisation(
  name: string,
  /** The production project's release; the others get `contract`. */
  options: { readonly productionContract?: ContractFactory } = {},
): Promise<SeededOrganisation> {
  const run = randomUUID().slice(0, 8);
  const organizationId = `${PREFIX}org-${name}-${run}`;
  const ownerId = await seedUser(`${name}-owner`);
  await db.insert(organization).values({
    id: organizationId,
    name: organizationId,
    slug: organizationId,
    createdAt: new Date(),
  });
  await addMember(organizationId, ownerId, "owner");

  const project = (slug: string, release: ContractFactory = contract) =>
    seedProject({
      organizationId,
      slug,
      protocolName: `${PREFIX}${name}-${run}:${slug}`,
      endpointSlug: `${PREFIX}${name}-${run}-${slug}`,
      userId: ownerId,
      contract: release,
    });

  return Object.freeze({
    organizationId,
    ownerId,
    production: await project("analytics", options.productionContract),
    staging: await project("analytics-staging"),
    other: await project("billing"),
  });
}

/**
 * Removes every row the fixtures created, including an aborted run's.
 *
 * Deleting an organisation cascades through projects to releases,
 * activations, credentials, sessions and request logs. Metering
 * deliberately has no foreign key, so fixture usage rows are removed first.
 * Users are held by releases and credentials without a cascade, so they go last.
 */
export async function purgeIsolationRows(): Promise<void> {
  await db.delete(usageMeterEvents).where(like(usageMeterEvents.organizationId, `${PREFIX}org-%`));
  // Usage snapshots have no foreign keys, so they outlive the organization rows.
  await db.delete(embedChatUsage).where(like(embedChatUsage.organizationId, `${PREFIX}org-%`));
  await db
    .delete(assistantCreditEvents)
    .where(like(assistantCreditEvents.organizationId, `${PREFIX}org-%`));
  await db
    .delete(organizationExecutionMonths)
    .where(like(organizationExecutionMonths.organizationId, `${PREFIX}org-%`));
  await db.delete(organization).where(like(organization.id, `${PREFIX}org-%`));
  await db.delete(user).where(like(user.id, `${PREFIX}user-%`));
}
