import { NextResponse } from "next/server";
import { z } from "zod";

import {
  createDeploymentCredential,
  listDeploymentCredentials,
} from "@/lib/deployment-credentials/store";
import { isSameOriginRequest } from "@/lib/http/same-origin";
import { getOrganizationRequestContext } from "@/lib/organizations/request-context";
import { getDefaultDeploymentTarget } from "@/lib/projects/provisioning";
import { can } from "@/lib/organizations/capabilities";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const noStoreHeaders = { "Cache-Control": "no-store" };
const createCredentialSchema = z.object({
  label: z.string().trim().min(1).max(80),
});

async function requestContext(request: Request) {
  const context = await getOrganizationRequestContext(request);
  if (!context) return null;

  const target = await getDefaultDeploymentTarget(context.organization.id, request.headers);
  return target ? { ...context, target } : null;
}

export async function GET(request: Request) {
  const context = await requestContext(request);
  if (!context) {
    return NextResponse.json(
      { error: "Select an organisation with a deployment target." },
      { status: 401, headers: noStoreHeaders },
    );
  }
  if (!can(context.membership.role, "credentials:manage")) {
    return NextResponse.json(
      {
        error: "Ask an organisation owner or admin to manage deployment credentials.",
      },
      { status: 403, headers: noStoreHeaders },
    );
  }

  try {
    const credentials = await listDeploymentCredentials(context.target.project.id);
    return NextResponse.json({ credentials }, { headers: noStoreHeaders });
  } catch {
    return NextResponse.json(
      { error: "Could not load deployment credentials." },
      { status: 500, headers: noStoreHeaders },
    );
  }
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json(
      { error: "Invalid request origin." },
      { status: 403, headers: noStoreHeaders },
    );
  }

  const context = await requestContext(request);
  if (!context) {
    return NextResponse.json(
      { error: "Select an organisation with a deployment target." },
      { status: 401, headers: noStoreHeaders },
    );
  }
  if (!can(context.membership.role, "credentials:manage")) {
    return NextResponse.json(
      {
        error: "Ask an organisation owner or admin to create a deployment credential.",
      },
      { status: 403, headers: noStoreHeaders },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Enter a name for the deployment credential." },
      { status: 400, headers: noStoreHeaders },
    );
  }
  const parsed = createCredentialSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Credential names must be between 1 and 80 characters." },
      { status: 400, headers: noStoreHeaders },
    );
  }

  try {
    const credential = await createDeploymentCredential({
      projectId: context.target.project.id,
      createdByUserId: context.session.user.id,
      label: parsed.data.label,
    });
    return NextResponse.json({ credential }, { status: 201, headers: noStoreHeaders });
  } catch {
    return NextResponse.json(
      { error: "Could not create the deployment credential." },
      { status: 500, headers: noStoreHeaders },
    );
  }
}
