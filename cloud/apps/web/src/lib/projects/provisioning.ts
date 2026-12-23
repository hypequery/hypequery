import { cache } from "react";
import { and, asc, eq } from "drizzle-orm";
import type { ProtocolDeploymentReleaseTarget } from "@hypequery/protocol";

import { db } from "@/db";
import { organization as authOrganization } from "@/db/auth-schema";
import { projects } from "@/db/schema";
import { checkProjectAllowance } from "@/lib/billing/plan-enforcement";
import { PlanLimitError } from "@/lib/billing/plan-limits";
import { DEFAULT_PROJECT, defaultProtocolProjectName } from "./default-target";
import { createEndpointSlug } from "./endpoint-slug";
import { projectProtocolTarget } from "./protocol-target";

type OrganizationIdentity = {
  id: string;
  slug: string;
};

export type DeploymentTargetInput = {
  project: {
    name: string;
    slug: string;
  };
  /**
   * The customer hostname label to claim exactly. Without it one is derived
   * from the organisation and project slugs, with a suffix on collision.
   */
  endpointSlug?: string;
  /** Refuse a slug the organisation already uses, instead of returning that project. */
  mustBeNew?: boolean;
};

/** A new project was asked for and the organisation already has one with its slug. */
export class ProjectExistsError extends Error {
  constructor(readonly slug: string) {
    super(`A project "${slug}" already exists.`);
    this.name = "ProjectExistsError";
  }
}

/** The requested `endpointSlug` belongs to another project. */
export class EndpointSlugTakenError extends Error {
  constructor() {
    super("The endpoint slug is taken.");
    this.name = "EndpointSlugTakenError";
  }
}

/**
 * A project and its protocol release target. The app has projects only
 * (decision 0014 §8): the project is the deployment target.
 */
export type ProvisionedDeploymentTarget = {
  project: {
    id: string;
    name: string;
    slug: string;
    protocolName: string;
    /** The immutable DNS label for this project's customer hostname. */
    endpointSlug: string;
    currentRevision: string | null;
  };
  target: ProtocolDeploymentReleaseTarget;
};

/** The project a member last selected in this browser; its value is a project ID. */
export const DEPLOYMENT_TARGET_COOKIE = "hypequery-project";

function resultFromRow(project: typeof projects.$inferSelect): ProvisionedDeploymentTarget {
  return {
    project: {
      id: project.id,
      name: project.name,
      slug: project.slug,
      protocolName: project.protocolName,
      endpointSlug: project.endpointSlug,
      currentRevision: project.currentRevision,
    },
    target: projectProtocolTarget(project.protocolName),
  };
}

async function projectBySlug(organizationId: string, slug: string) {
  const rows = await db
    .select()
    .from(projects)
    .where(and(eq(projects.organizationId, organizationId), eq(projects.slug, slug)))
    .limit(1);
  return rows[0];
}

function selectedProjectId(headers: Headers) {
  const cookie = headers.get("cookie");
  if (!cookie) return null;

  for (const part of cookie.split(";")) {
    const [name, ...value] = part.trim().split("=");
    if (name === DEPLOYMENT_TARGET_COOKIE) {
      return decodeURIComponent(value.join("="));
    }
  }

  return null;
}

export const listDeploymentTargets = cache(
  async (organizationId: string): Promise<ProvisionedDeploymentTarget[]> => {
    const rows = await db
      .select()
      .from(projects)
      .where(eq(projects.organizationId, organizationId))
      .orderBy(asc(projects.createdAt), asc(projects.id));
    return rows.map(resultFromRow);
  },
);

export async function getDeploymentTargetByProjectId(
  organizationId: string,
  projectId: string,
): Promise<ProvisionedDeploymentTarget | null> {
  const rows = await db
    .select()
    .from(projects)
    .where(and(eq(projects.organizationId, organizationId), eq(projects.id, projectId)))
    .limit(1);
  const row = rows[0];
  return row ? resultFromRow(row) : null;
}

const readDefaultDeploymentTarget = cache(
  async (
    organizationId: string,
    projectId: string | null,
  ): Promise<ProvisionedDeploymentTarget | null> => {
    const targets = await listDeploymentTargets(organizationId);
    return targets.find((target) => target.project.id === projectId) ?? targets[0] ?? null;
  },
);
/**
 * The project this request works on: the one selected in this browser (the
 * project cookie), else the organization's oldest. Every caller passes the
 * request's headers, so a read and a later write resolve the same project.
 */
export function getDefaultDeploymentTarget(organizationId: string, headers: Headers) {
  return readDefaultDeploymentTarget(organizationId, selectedProjectId(headers));
}

/**
 * Creates the organization's project with this slug, or returns the existing
 * one (`mustBeNew` throws `ProjectExistsError` instead). The database resolves both hostname collisions and concurrent creation.
 * A new project must fit the plan's projects; past it this throws
 * `PlanLimitError`, which each caller answers in its own shape. Two creates
 * racing at the limit can both pass: the count isn't locked.
 */
export async function provisionDeploymentTarget(
  organization: OrganizationIdentity,
  input: DeploymentTargetInput,
): Promise<ProvisionedDeploymentTarget> {
  const existing = async () => {
    const found = await projectBySlug(organization.id, input.project.slug);
    if (found && input.mustBeNew) throw new ProjectExistsError(input.project.slug);
    return found;
  };
  let project = await existing();
  if (!project) {
    const refusal = await checkProjectAllowance(organization.id);
    if (refusal) throw new PlanLimitError(refusal);
  }

  const exact = input.endpointSlug;
  for (let attempt = 0; !project && attempt < (exact ? 1 : 10); attempt++) {
    const inserted = await db
      .insert(projects)
      .values({
        organizationId: organization.id,
        name: input.project.name,
        slug: input.project.slug,
        protocolName: defaultProtocolProjectName(organization, input.project.slug),
        endpointSlug:
          exact ?? createEndpointSlug(organization.slug, input.project.slug, attempt > 0),
      })
      .onConflictDoNothing()
      .returning();
    // Another writer may have created the same project; return it. Otherwise the
    // hostname was claimed by a different project; retry with a short suffix.
    project = inserted[0] ?? (await existing());
  }

  if (!project) {
    if (exact) throw new EndpointSlugTakenError();
    throw new Error("Could not provision the project.");
  }

  return resultFromRow(project);
}

/**
 * Renames the request's selected project (see `getDefaultDeploymentTarget`).
 * An `endpointSlug` moves its address too; callers allow that only before the
 * first deployment. A taken one throws `EndpointSlugTakenError`.
 */
export async function updateDeploymentTarget(
  organization: OrganizationIdentity,
  headers: Headers,
  input: DeploymentTargetInput,
): Promise<ProvisionedDeploymentTarget | null> {
  const existing = await getDefaultDeploymentTarget(organization.id, headers);
  if (!existing) return null;

  const protocolName =
    input.project.slug === existing.project.slug
      ? existing.project.protocolName
      : defaultProtocolProjectName(organization, input.project.slug);

  const updatedRows = await db
    .update(projects)
    .set({
      name: input.project.name,
      slug: input.project.slug,
      protocolName,
      ...(input.endpointSlug ? { endpointSlug: input.endpointSlug } : {}),
    })
    .where(and(eq(projects.id, existing.project.id), eq(projects.organizationId, organization.id)))
    .returning()
    .catch((error: unknown) => {
      if (input.endpointSlug && isUniqueViolation(error)) throw new EndpointSlugTakenError();
      throw error;
    });
  const updated = updatedRows[0];
  return updated ? resultFromRow(updated) : null;
}

function isUniqueViolation(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  if ((error as { code?: unknown }).code === "23505") return true;
  return isUniqueViolation((error as { cause?: unknown }).cause);
}

export async function provisionDefaultDeploymentTarget(
  organization: OrganizationIdentity,
): Promise<ProvisionedDeploymentTarget> {
  return provisionDeploymentTarget(organization, {
    project: DEFAULT_PROJECT,
  });
}

/** The organization slug, for callers that only hold its ID. */
export async function organizationIdentity(
  organizationId: string,
): Promise<OrganizationIdentity | null> {
  const rows = await db
    .select({ id: authOrganization.id, slug: authOrganization.slug })
    .from(authOrganization)
    .where(eq(authOrganization.id, organizationId))
    .limit(1);
  return rows[0] ?? null;
}
