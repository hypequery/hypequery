import { NextResponse } from "next/server";

import {
  postgresDeploymentActivationRegistry,
  readVerifiedStoredDeploymentRelease,
} from "@/lib/control-plane/postgres";
import { createCloudGatewayRegistry } from "@/lib/endpoints/gateway-contract";
import { memberDatasetAccess } from "@/lib/dataset-access/member";
import { withoutDatasets } from "@/lib/dataset-access/narrow";
import { can } from "@/lib/organizations/capabilities";
import { getOrganizationRequestContext } from "@/lib/organizations/request-context";
import { getDefaultDeploymentTarget } from "@/lib/projects/provisioning";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  const context = await getOrganizationRequestContext(request);
  if (!context) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }
  // The release's APIs and source paths: for members who see the workspace.
  if (!can(context.membership.role, "workspace:view")) {
    return NextResponse.json({ error: "Your role cannot view the workspace." }, { status: 403 });
  }

  const target = await getDefaultDeploymentTarget(context.organization.id, request.headers);
  if (!target) {
    return NextResponse.json({ error: "Deployment target not found." }, { status: 404 });
  }

  const activation = await postgresDeploymentActivationRegistry.current(target.target);
  const stored = activation
    ? await readVerifiedStoredDeploymentRelease(activation.releaseIdentity)
    : undefined;
  const access = stored
    ? await memberDatasetAccess(
        { projectId: target.project.id, userId: context.session.user.id },
        stored.bundle.contract,
      )
    : undefined;
  const registry = createCloudGatewayRegistry({
    target: target.target,
    deployment:
      stored && access ? withoutDatasets(stored.bundle.contract, access.closed) : undefined,
    executionAvailable: false,
  });

  return NextResponse.json({
    apis: registry.endpoints.slice(0, 20).map((endpoint) => ({
      key: endpoint.key,
      name: endpoint.name,
      method: endpoint.method,
    })),
    // File names can name a closed dataset.
    files:
      (access?.closed.size ? undefined : stored)?.bundle.manifest.source?.files
        .slice(0, 30)
        .map((file) => ({
          path: file.path,
          entrypoint: file.path === stored?.bundle.manifest.source?.entrypoint,
        })) ?? [],
  });
}
