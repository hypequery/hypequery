import { NextResponse } from "next/server";

import { readActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import {
  contractCustomerScope,
  flaggedCustomerScope,
} from "@/lib/customer-access/contract-customer-scope";
import { readProjectTables } from "@/lib/customer-access/project-tables-store";
import { can } from "@/lib/organizations/capabilities";
import { getOrganizationRequestContext } from "@/lib/organizations/request-context";
import { getDefaultDeploymentTarget } from "@/lib/projects/provisioning";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const noStore = { "Cache-Control": "no-store" };
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: noStore });

async function resolve(request: Request) {
  const context = await getOrganizationRequestContext(request);
  if (!context) return { response: json({ error: "Select an organisation to continue." }, 401) };
  if (!can(context.membership.role, "workspace:view"))
    return { response: json({ error: "Your role cannot review customer access." }, 403) };
  const target = await getDefaultDeploymentTarget(context.organization.id, request.headers);
  if (!target)
    return { response: json({ error: "No deployment target has been provisioned." }, 404) };
  return { target };
}

type Target = NonNullable<Awaited<ReturnType<typeof getDefaultDeploymentTarget>>>;

async function scopes(target: Target) {
  const [active, scanned] = await Promise.all([
    readActiveDeploymentContract(target.target),
    readProjectTables(target.project.id),
  ]);
  if (!active) return null;
  return contractCustomerScope(active.deployment, scanned);
}

/** Each live dataset's customer scope, and how many hold customers' rows without being scoped. */
export async function GET(request: Request) {
  const resolved = await resolve(request);
  if (resolved.response) return resolved.response;
  const datasets = await scopes(resolved.target);
  if (!datasets) return json({ live: false, datasets: [], unscoped: 0 });
  const unscoped = flaggedCustomerScope(datasets).length;
  return json({ live: true, datasets, unscoped });
}
