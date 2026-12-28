import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { KeysWorkspace } from "@/components/credentials/keys-workspace";
import { getOrganizationContext } from "@/lib/organizations/request-context";
import { can } from "@/lib/organizations/capabilities";
import { getDefaultDeploymentTarget } from "@/lib/projects/provisioning";
import { readActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import { customerEndpointOrigin } from "@/lib/endpoints/customer-host";
import { customerScoped } from "@/lib/semantic-draft/evidence/customer-scope";
import type { KeyExample } from "@/components/credentials/key-audience";
import { keyPolicyOf, type KeyPolicy } from "@/lib/gateway-credentials/key-policy";

export const metadata: Metadata = { title: "Keys" };

export const dynamic = "force-dynamic";

/**
 * What a new key's dialog needs from the active release: one published API
 * for its first request (a customer-scoped one when there is, so the request
 * shows the customer header) and the roles and scopes datasets ask for. Both
 * null before publishing.
 */
async function releaseForKeys(
  organizationId: string,
  requestHeaders: Headers,
): Promise<{ example: KeyExample | null; policy: KeyPolicy | null }> {
  const target = await getDefaultDeploymentTarget(organizationId, requestHeaders);
  if (!target) return { example: null, policy: null };
  const live = await readActiveDeploymentContract(target.target);
  if (!live) return { example: null, policy: null };
  const all = live.deployment.datasets;
  const policy = keyPolicyOf(all);
  const datasets = all.filter((dataset) => dataset.endpoint?.path);
  const dataset = datasets.find(customerScoped) ?? datasets[0];
  if (!dataset?.endpoint?.path) return { example: null, policy };
  return {
    example: {
      url: `${customerEndpointOrigin(target.project.endpointSlug)}${dataset.endpoint.path}`,
      dataset: String(dataset.name),
      measure: dataset.measures[0] ? String(dataset.measures[0].name) : null,
      dimension: dataset.dimensions.find((dimension) => dimension.groupable)?.name ?? null,
      scoped: customerScoped(dataset),
    },
    policy,
  };
}

export default async function ApiKeysPage() {
  const requestHeaders = new Headers(await headers());
  const context = await getOrganizationContext(requestHeaders);
  if (!context) redirect("/login");

  const canManage = can(context.membership.role, "credentials:manage");
  return (
    <div className="w-full">
      {canManage ? (
        <KeysWorkspace
          {...await releaseForKeys(context.organization.id, requestHeaders)}
          signing={
            can(context.membership.role, "embed:view")
              ? { canManage: can(context.membership.role, "embed:manage") }
              : null
          }
        />
      ) : (
        <p className="px-4 py-5 text-base text-muted-foreground">
          Ask an organisation owner or admin to manage API keys.
        </p>
      )}
    </div>
  );
}
