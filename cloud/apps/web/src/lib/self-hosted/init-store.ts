import { and, eq } from "drizzle-orm";

import { auth } from "@/auth";
import { db } from "@/db";
import { member, organization, user } from "@/db/schema";
import { slugify } from "@/lib/onboarding/workspace-slug";
import { can } from "@/lib/organizations/capabilities";
import {
  readProjectConnection,
  saveProjectConnection,
} from "@/lib/project-connection/connection-service";
import { DEFAULT_PROJECT } from "@/lib/projects/default-target";
import {
  getDeploymentTargetByProjectId,
  provisionDeploymentTarget,
} from "@/lib/projects/provisioning";

import type { InitProject, InitStore } from "./init";

async function targetOf(project: InitProject) {
  const target = await getDeploymentTargetByProjectId(project.organizationId, project.projectId);
  if (!target) throw new Error("The project init created is gone.");
  return target;
}

/** Init through the same code paths the app's own pages use. */
export const initStore: InitStore = {
  async findUserId(email) {
    const rows = await db.select({ id: user.id }).from(user).where(eq(user.email, email)).limit(1);
    return rows[0]?.id ?? null;
  },

  async createUser({ email, name, password }) {
    // Better Auth's own writes, so its hooks run (the first account's
    // admission, a default organisation) and the password is hashed its way.
    // No mail is sent: the operator vouches for this address.
    const context = await auth.$context;
    const created = await context.internalAdapter.createUser(
      { email, name, emailVerified: true },
      { method: "admin" },
    );
    await context.internalAdapter.linkAccount({
      userId: created.id,
      providerId: "credential",
      accountId: created.id,
      password: await context.password.hash(password),
    });
    return created.id;
  },

  async findOrganizationId(slug) {
    const rows = await db
      .select({ id: organization.id })
      .from(organization)
      .where(eq(organization.slug, slug))
      .limit(1);
    return rows[0]?.id ?? null;
  },

  async managesOrganization(userId, organizationId) {
    const [row] = await db
      .select({ role: member.role })
      .from(member)
      .where(and(eq(member.userId, userId), eq(member.organizationId, organizationId)))
      .limit(1);
    return can(row?.role, "project:create") && can(row?.role, "connection:manage");
  },

  async createOrganization({ name, slug, userId }) {
    const created = await auth.api.createOrganization({ body: { name, slug, userId } });
    if (!created) throw new Error("Could not create the organisation.");
    return created.id;
  },

  async ensureProject({ organizationId, slug, projectName }) {
    const target = await provisionDeploymentTarget(
      { id: organizationId, slug },
      {
        project: { name: projectName, slug: slugify(projectName) || DEFAULT_PROJECT.slug },
        endpointSlug: slug,
      },
    );
    return { organizationId, projectId: target.project.id };
  },

  async hasConnection(project) {
    return (await readProjectConnection(project.organizationId, await targetOf(project))) !== null;
  },

  async saveConnection(project, userId, connection) {
    const outcome = await saveProjectConnection(
      { organizationId: project.organizationId, userId, target: await targetOf(project) },
      connection,
    );
    return outcome.status === "saved"
      ? { saved: true }
      : { saved: false, message: outcome.message };
  },
};
