import { NextResponse } from "next/server";
import { z } from "zod";

import { isSameOriginRequest } from "@/lib/http/same-origin";
import { getOrganizationRequestContext } from "@/lib/organizations/request-context";
import {
  DEPLOYMENT_TARGET_COOKIE,
  getDeploymentTargetByProjectId,
} from "@/lib/projects/provisioning";

export const dynamic = "force-dynamic";

const selectionSchema = z.object({
  projectId: z.string().uuid(),
});
const noStoreHeaders = { "Cache-Control": "no-store" };

export async function PUT(request: Request) {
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

  const parsed = selectionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Select a valid project." },
      { status: 400, headers: noStoreHeaders },
    );
  }

  const target = await getDeploymentTargetByProjectId(
    context.organization.id,
    parsed.data.projectId,
  );
  if (!target) {
    return NextResponse.json(
      { error: "Project not found." },
      { status: 404, headers: noStoreHeaders },
    );
  }

  const response = NextResponse.json({ target }, { headers: noStoreHeaders });
  response.cookies.set(DEPLOYMENT_TARGET_COOKIE, target.project.id, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 24 * 365,
  });
  return response;
}
