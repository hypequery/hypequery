import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { ApiExplorer } from "@/components/api-explorer/api-explorer";
import { hasClickHouseConnection } from "@/lib/clickhouse/connection-store";
import {
  createCloudGatewayRegistry,
  serializeCloudGatewayRegistry,
} from "@/lib/endpoints/gateway-contract";
import { getOrganizationContext } from "@/lib/organizations/request-context";
import { getDefaultDeploymentTarget } from "@/lib/projects/provisioning";
import { setupRoute } from "@/lib/onboarding/stage";
import { readMemberContract } from "@/lib/control-plane/member-contract";
import { isExecutionPoolConfigured } from "@/lib/execution/executor-destination";
import { WorkspaceAccessNotice } from "@/components/app/workspace-access-notice";
import { can } from "@/lib/organizations/capabilities";
import { customerEndpointOrigin } from "@/lib/endpoints/customer-host";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "API Explorer",
};

export default async function ApiExplorerPage({
  searchParams,
}: {
  searchParams: Promise<{ api?: string | string[] }>;
}) {
  const { api } = await searchParams;
  const selectedEndpointKey = Array.isArray(api) ? api[0] : api;
  const requestHeaders = new Headers(await headers());
  const context = await getOrganizationContext(requestHeaders);
  if (!context) redirect("/login");
  if (!can(context.membership.role, "workspace:view")) return <WorkspaceAccessNotice />;

  const target = await getDefaultDeploymentTarget(context.organization.id, requestHeaders);
  if (!target) redirect(setupRoute({ organization: context, target }));

  const [snapshot, connectionConfigured] = await Promise.all([
    readMemberContract(
      { projectId: target.project.id, userId: context.session.user.id },
      target.target,
    ),
    hasClickHouseConnection(target.project.id),
  ]);
  const registry = serializeCloudGatewayRegistry(
    createCloudGatewayRegistry({
      target: target.target,
      deployment: snapshot?.deployment,
      executionAvailable: isExecutionPoolConfigured() && connectionConfigured,
    }),
  );

  return (
    <ApiExplorer
      registry={registry}
      selectedEndpointKey={selectedEndpointKey}
      releaseIdentity={snapshot?.releaseIdentity}
      connectionConfigured={connectionConfigured}
      target={target.target}
      canConfigure={can(context.membership.role, "connection:manage")}
      canDeploy={!snapshot?.limitedForMember && can(context.membership.role, "deployment:publish")}
      canManageKeys={can(context.membership.role, "credentials:manage")}
      customerOrigin={customerEndpointOrigin(target.project.endpointSlug)}
    />
  );
}
