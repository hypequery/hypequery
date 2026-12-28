import { NextResponse } from "next/server";
import { z } from "zod";

import { readJson } from "@/lib/http/bounded-body";
import { isSameOriginRequest } from "@/lib/http/same-origin";
import { getOrganizationRequestContext } from "@/lib/organizations/request-context";
import { getDeploymentTargetByProjectId } from "@/lib/projects/provisioning";
import { rememberSelectedProject } from "@/lib/projects/selection-cookie";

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

  const parsed = selectionSchema.safeParse(await readJson(request));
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
  rememberSelectedProject(response, target.project.id);
  return response;
}
