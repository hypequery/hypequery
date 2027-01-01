import { NextResponse } from "next/server";
import { z } from "zod";

import { auth } from "@/auth";
import { PLAN_LIMIT_STATUS, PlanLimitError, planLimitBody } from "@/lib/billing/plan-limits";
import { readJson } from "@/lib/http/bounded-body";
import { isSameOriginRequest } from "@/lib/http/same-origin";
import { isWorkspaceSlugAvailable, removeNewOrganization } from "@/lib/onboarding/workspace";
import {
  WORKSPACE_SLUG_TAKEN,
  slugify,
  workspaceSlugProblem,
} from "@/lib/onboarding/workspace-slug";
import { can } from "@/lib/organizations/capabilities";
import { ORGANIZATION_CREATION_REFUSED } from "@/lib/organizations/creation";
import { getOrganizationContext, getRequestSession } from "@/lib/organizations/request-context";
import { DEFAULT_PROJECT } from "@/lib/projects/default-target";
import {
  EndpointSlugTakenError,
  getDefaultDeploymentTarget,
  provisionDeploymentTarget,
  updateDeploymentTarget,
} from "@/lib/projects/provisioning";

export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "no-store" };

const workspaceSchema = z
  .object({
    organisation: z.object({ name: z.string().trim().min(2).max(80) }).strict(),
    project: z.object({ name: z.string().trim().min(1).max(80) }).strict(),
    slug: z.string().trim(),
  })
  .strict();

function json(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, { status, headers: noStore });
}

const taken = () => json({ error: WORKSPACE_SLUG_TAKEN, field: "slug" }, 409);

function apiStatus(error: unknown) {
  if (!error || typeof error !== "object") return null;
  const { status, statusCode } = error as { status?: unknown; statusCode?: unknown };
  if (statusCode === 403 || status === "FORBIDDEN") return 403;
  return null;
}

/**
 * The first setup step: the organisation, its first project and the slug that
 * names both (`<slug>.hypequery.app`). The server checks the slug again; one
 * taken between the form's check and this request answers 409 with
 * `field: "slug"`. A new organisation whose project can't be created is
 * removed again, so the pair is created together or not at all.
 */
export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return json({ error: "Invalid request origin." }, 403);

  const session = await getRequestSession(request.headers);
  if (!session?.user) return json({ error: "Sign in to continue." }, 401);

  const parsed = workspaceSchema.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: "Enter an organisation and project name." }, 400);
  const { organisation, project, slug } = parsed.data;
  const problem = workspaceSlugProblem(slug);
  if (problem) return json({ error: problem, field: "slug" }, 400);
  const projectInput = { name: project.name, slug: slugify(project.name) || DEFAULT_PROJECT.slug };

  const context = await getOrganizationContext(request.headers);
  if (context) return updateWorkspace(request, context, { organisation, projectInput, slug });

  if (!(await isWorkspaceSlugAvailable(slug))) return taken();

  let organizationId: string;
  try {
    const created = await auth.api.createOrganization({
      headers: request.headers,
      body: { name: organisation.name, slug },
    });
    if (!created) throw new Error("Could not create the organisation.");
    organizationId = created.id;
  } catch (error) {
    if (apiStatus(error) === 403) {
      return json({ error: ORGANIZATION_CREATION_REFUSED }, 403);
    }
    // Most likely the slug was claimed since the check above.
    if (!(await isWorkspaceSlugAvailable(slug).catch(() => true))) return taken();
    console.error("Could not create the organisation.", error);
    return json({ error: "Could not create the organisation." }, 500);
  }

  try {
    const target = await provisionDeploymentTarget(
      { id: organizationId, slug },
      { project: projectInput, endpointSlug: slug },
    );
    return json({ organizationId, target });
  } catch (error) {
    await removeNewOrganization(organizationId);
    if (error instanceof EndpointSlugTakenError) return taken();
    if (error instanceof PlanLimitError) {
      return json(planLimitBody(error.refusal), PLAN_LIMIT_STATUS);
    }
    console.error("Could not create the project.", error);
    return json({ error: "Could not create the project." }, 500);
  }
}

type Context = NonNullable<Awaited<ReturnType<typeof getOrganizationContext>>>;

/**
 * Back on the step with an organisation: rename it and its project, and move
 * the slug while nothing is deployed. A deployed project keeps its address.
 */
async function updateWorkspace(
  request: Request,
  context: Context,
  input: {
    organisation: { name: string };
    projectInput: { name: string; slug: string };
    slug: string;
  },
) {
  const { organization, membership } = context;
  if (!can(membership.role, "organization:manage") || !can(membership.role, "project:create")) {
    return json({ error: "Ask an organisation owner or admin to change these details." }, 403);
  }

  const existing = await getDefaultDeploymentTarget(organization.id, request.headers);
  const deployed = Boolean(existing?.project.currentRevision);
  const slug = deployed && existing ? existing.project.endpointSlug : input.slug;
  if (!(await isWorkspaceSlugAvailable(slug, organization.id))) return taken();

  const data = {
    ...(input.organisation.name === organization.name ? {} : { name: input.organisation.name }),
    ...(slug === organization.slug ? {} : { slug }),
  };
  const renamed = Object.keys(data).length > 0;
  try {
    if (renamed) {
      await auth.api.updateOrganization({
        headers: request.headers,
        body: { organizationId: organization.id, data },
      });
    }
  } catch (error) {
    if (!(await isWorkspaceSlugAvailable(slug, organization.id).catch(() => true))) return taken();
    console.error("Could not update the organisation.", error);
    return json({ error: "Could not update the organisation." }, 500);
  }

  const identity = { id: organization.id, slug };
  try {
    const target = existing
      ? await updateDeploymentTarget(identity, request.headers, {
          project: {
            name: input.projectInput.name,
            slug: deployed ? existing.project.slug : input.projectInput.slug,
          },
          ...(deployed || slug === existing.project.endpointSlug ? {} : { endpointSlug: slug }),
        })
      : await provisionDeploymentTarget(identity, {
          project: input.projectInput,
          endpointSlug: slug,
        });
    return json({ organizationId: organization.id, target });
  } catch (error) {
    // The organisation is saved by Better Auth, outside the project's transaction, so it is put back.
    if (renamed) await restoreOrganization(request, organization);
    if (error instanceof EndpointSlugTakenError) return taken();
    if (error instanceof PlanLimitError) {
      return json(planLimitBody(error.refusal), PLAN_LIMIT_STATUS);
    }
    console.error("Could not save the project.", error);
    return json({ error: "Could not save the project." }, 500);
  }
}

/** Undoes a rename whose project couldn't follow it; a failure is logged, not thrown. */
async function restoreOrganization(
  request: Request,
  { id, name, slug }: Context["organization"],
): Promise<void> {
  try {
    await auth.api.updateOrganization({
      headers: request.headers,
      body: { organizationId: id, data: { name, slug } },
    });
  } catch (error) {
    console.error("Could not undo the organisation's rename.", error);
  }
}
