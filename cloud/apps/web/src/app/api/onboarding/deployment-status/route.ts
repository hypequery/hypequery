import { NextResponse } from "next/server";

import { hasDeploymentRelease } from "@/lib/deployments/overview";
import { getOrganizationRequestContext } from "@/lib/organizations/request-context";
import { getDefaultDeploymentTarget } from "@/lib/projects/provisioning";
import { can } from "@/lib/organizations/capabilities";
import { readActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import { hasClickHouseConnection } from "@/lib/clickhouse/connection-store";
import { isExecutionPoolConfigured } from "@/lib/execution/executor-destination";
import { latestDeploymentOperation } from "@/lib/deployments/latest-operation";
import { deploymentReadiness } from "@/lib/deployments/readiness";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const noStoreHeaders = { "Cache-Control": "no-store" };

export async function GET(request: Request) {
  const context = await getOrganizationRequestContext(request);
  if (!context) {
    return NextResponse.json(
      { error: "Select an organisation to continue." },
      { status: 401, headers: noStoreHeaders },
    );
  }
  const target = await getDefaultDeploymentTarget(context.organization.id, request.headers);
  if (!can(context.membership.role, "workspace:view"))
    return NextResponse.json(
      { error: "Your role cannot view deployment state." },
      { status: 403, headers: noStoreHeaders },
    );
  if (!target) {
    return NextResponse.json(
      { error: "No deployment target has been provisioned." },
      { status: 404, headers: noStoreHeaders },
    );
  }
  const [stored, active, connectionConfigured, operation] = await Promise.all([
    hasDeploymentRelease(target.project.id),
    readActiveDeploymentContract(target.target),
    hasClickHouseConnection(target.project.id),
    latestDeploymentOperation(target.project.id),
  ]);
  return NextResponse.json(
    deploymentReadiness({
      stored,
      activeReleaseIdentity: active?.releaseIdentity ?? null,
      connectionConfigured,
      executorConfigured: isExecutionPoolConfigured(),
      operation,
    }),
    { headers: noStoreHeaders },
  );
}
