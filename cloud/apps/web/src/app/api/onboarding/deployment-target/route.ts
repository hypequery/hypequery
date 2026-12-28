import { NextResponse } from "next/server";
import { z } from "zod";

import { readJson } from "@/lib/http/bounded-body";
import {
  getDefaultDeploymentTarget,
  ProjectExistsError,
  provisionDeploymentTarget,
  updateDeploymentTarget,
} from "@/lib/projects/provisioning";
import { hasClickHouseConnection } from "@/lib/clickhouse/connection-store";
import { serverEnvironment } from "@/lib/config/server-environment";
import { isSameOriginRequest } from "@/lib/http/same-origin";
import { getOrganizationRequestContext } from "@/lib/organizations/request-context";
import { SLUG_PATTERN } from "@/lib/organizations/slug";
import { can } from "@/lib/organizations/capabilities";
import { PLAN_LIMIT_STATUS, PlanLimitError, planLimitBody } from "@/lib/billing/plan-limits";
import { readManagedBy } from "@/lib/semantic-draft/draft/store";

export const dynamic = "force-dynamic";

const targetSchema = z
  .object({
    project: z.object({
      name: z.string().trim().min(1).max(80),
      slug: z.string().trim().min(1).max(64).regex(SLUG_PATTERN),
    }),
  })
  .strict();

type Target = NonNullable<Awaited<ReturnType<typeof getDefaultDeploymentTarget>>>;

function response(target: Target, extra: Record<string, unknown> = {}) {
  return NextResponse.json({ target, ...extra }, { headers: { "Cache-Control": "no-store" } });
}

/** The AI data-model chat is offered once ClickHouse is connected, until code takes over. */
async function aiAvailable(target: Target) {
  if (!serverEnvironment().anthropicEnabled) return false;
  const [connected, managedBy] = await Promise.all([
    hasClickHouseConnection(target.project.id),
    readManagedBy(target.project.id),
  ]);
  return connected && managedBy !== "code";
}

export async function GET(request: Request) {
  const context = await getOrganizationRequestContext(request);
  if (!context) {
    return NextResponse.json({ error: "Select an organisation to continue." }, { status: 401 });
  }

  const target = await getDefaultDeploymentTarget(context.organization.id, request.headers);
  if (!target) {
    return NextResponse.json(
      { error: "No deployment target has been provisioned." },
      { status: 404 },
    );
  }

  return response(target, { aiAvailable: await aiAvailable(target) });
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json(
      { error: "Invalid request origin." },
      { status: 403, headers: { "Cache-Control": "no-store" } },
    );
  }

  const context = await getOrganizationRequestContext(request);
  if (!context) {
    return NextResponse.json({ error: "Select an organisation to continue." }, { status: 401 });
  }

  // Creating a project is for Owners and Admins, whether or not one exists yet; anyone
  // reads the existing one with GET.
  if (!can(context.membership.role, "project:create")) {
    return NextResponse.json(
      {
        error: "Ask an organisation owner or admin to create the deployment target.",
      },
      { status: 403 },
    );
  }

  const existing = await getDefaultDeploymentTarget(context.organization.id, request.headers);
  if (existing) return response(existing);

  const body = await readJson(request);
  const parsed = targetSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Enter a valid project name and slug." }, { status: 400 });
  }

  try {
    const target = await provisionDeploymentTarget(
      {
        id: context.organization.id,
        slug: context.organization.slug,
      },
      parsed.data,
    );
    return response(target);
  } catch (error) {
    if (error instanceof PlanLimitError)
      return NextResponse.json(planLimitBody(error.refusal), { status: PLAN_LIMIT_STATUS });
    console.error("Could not provision the deployment target.", error);
    return NextResponse.json(
      { error: "Could not provision the deployment target." },
      { status: 500 },
    );
  }
}

export async function PATCH(request: Request) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json(
      { error: "Invalid request origin." },
      { status: 403, headers: { "Cache-Control": "no-store" } },
    );
  }

  const context = await getOrganizationRequestContext(request);
  if (!context) {
    return NextResponse.json({ error: "Select an organisation to continue." }, { status: 401 });
  }
  if (!can(context.membership.role, "project:create")) {
    return NextResponse.json(
      { error: "Ask an organisation owner or admin to update the project." },
      { status: 403 },
    );
  }

  const parsed = targetSchema.safeParse(await readJson(request));
  if (!parsed.success) {
    return NextResponse.json({ error: "Enter a valid project name and slug." }, { status: 400 });
  }

  const existing = await getDefaultDeploymentTarget(context.organization.id, request.headers);
  if (!existing) {
    return NextResponse.json(
      { error: "No deployment target has been provisioned." },
      { status: 404 },
    );
  }
  if (existing.project.currentRevision && parsed.data.project.slug !== existing.project.slug) {
    return NextResponse.json(
      {
        error: "The project slug cannot be changed after the first deployment.",
      },
      { status: 409 },
    );
  }

  try {
    const target = await updateDeploymentTarget(
      {
        id: context.organization.id,
        slug: context.organization.slug,
      },
      request.headers,
      parsed.data,
    );
    if (!target) {
      return NextResponse.json(
        { error: "No deployment target has been provisioned." },
        { status: 404 },
      );
    }
    return response(target);
  } catch (error) {
    if (error instanceof ProjectExistsError)
      return NextResponse.json(
        { error: "Could not update the project. The slug is already in use." },
        { status: 409 },
      );
    console.error("Could not update the project.", error);
    return NextResponse.json({ error: "Could not update the project." }, { status: 500 });
  }
}
