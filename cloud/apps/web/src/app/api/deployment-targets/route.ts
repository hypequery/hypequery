import { NextResponse } from "next/server";
import { z } from "zod";

import { isSameOriginRequest } from "@/lib/http/same-origin";
import { getOrganizationRequestContext } from "@/lib/organizations/request-context";
import { SLUG_PATTERN } from "@/lib/organizations/slug";
import {
  DEPLOYMENT_TARGET_COOKIE,
  listDeploymentTargets,
  ProjectExistsError,
  provisionDeploymentTarget,
} from "@/lib/projects/provisioning";
import { can } from "@/lib/organizations/capabilities";
import { PLAN_LIMIT_STATUS, PlanLimitError, planLimitBody } from "@/lib/billing/plan-limits";

export const dynamic = "force-dynamic";

const projectSchema = z.object({
  name: z.string().trim().min(1).max(80),
  slug: z.string().trim().min(1).max(64).regex(SLUG_PATTERN),
});
const targetSchema = z.object({ project: projectSchema }).strict();

const noStoreHeaders = { "Cache-Control": "no-store" };

export async function GET(request: Request) {
  const context = await getOrganizationRequestContext(request);
  if (!context) {
    return NextResponse.json(
      { error: "Select an organisation to continue." },
      { status: 401, headers: noStoreHeaders },
    );
  }

  return NextResponse.json(
    {
      targets: await listDeploymentTargets(context.organization.id),
      canCreate: can(context.membership.role, "project:create"),
    },
    { headers: noStoreHeaders },
  );
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json(
      { error: "Invalid request origin." },
      { status: 403, headers: noStoreHeaders },
    );
  }

  const context = await getOrganizationRequestContext(request);
  if (!context) {
    return NextResponse.json(
      { error: "Select an organisation to continue." },
      { status: 401, headers: noStoreHeaders },
    );
  }
  if (!can(context.membership.role, "project:create")) {
    return NextResponse.json(
      { error: "Ask an organisation owner or admin to add projects." },
      { status: 403, headers: noStoreHeaders },
    );
  }

  const body: unknown = await request.json().catch(() => null);
  // The app has projects only (decision 0014 §8): there is no environment to add.
  if (typeof body === "object" && body !== null && "environment" in body) {
    return NextResponse.json(
      { error: "hypequery has no environments. Create a project instead." },
      { status: 400, headers: noStoreHeaders },
    );
  }
  const parsed = targetSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Enter a valid project name and slug." },
      { status: 400, headers: noStoreHeaders },
    );
  }

  try {
    const target = await provisionDeploymentTarget(
      { id: context.organization.id, slug: context.organization.slug },
      { project: parsed.data.project, mustBeNew: true },
    );
    const response = NextResponse.json({ target }, { status: 201, headers: noStoreHeaders });
    response.cookies.set(DEPLOYMENT_TARGET_COOKIE, target.project.id, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 60 * 60 * 24 * 365,
    });
    return response;
  } catch (error) {
    if (error instanceof PlanLimitError)
      return NextResponse.json(planLimitBody(error.refusal), {
        status: PLAN_LIMIT_STATUS,
        headers: noStoreHeaders,
      });
    // The slug comes from the name, so a similar name can clash too: say which address is taken.
    if (error instanceof ProjectExistsError)
      return NextResponse.json(
        {
          error: `A project with the address "${error.slug}" already exists. Choose a different name.`,
        },
        { status: 409, headers: noStoreHeaders },
      );
    console.error("Could not create the project.", error);
    return NextResponse.json(
      { error: "Could not create the project." },
      { status: 500, headers: noStoreHeaders },
    );
  }
}
