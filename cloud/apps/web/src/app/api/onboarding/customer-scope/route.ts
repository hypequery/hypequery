import { NextResponse } from "next/server";

import { readLiveCustomerScope } from "@/lib/customer-access/live-customer-scope";
import { can } from "@/lib/organizations/capabilities";
import { getOrganizationRequestContext } from "@/lib/organizations/request-context";
import { getDefaultDeploymentTarget } from "@/lib/projects/provisioning";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const noStore = { "Cache-Control": "no-store" };
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: noStore });

/** Each live dataset's customer scope; none before the first release. */
export async function GET(request: Request) {
  const context = await getOrganizationRequestContext(request);
  if (!context) return json({ error: "Select an organisation to continue." }, 401);
  if (!can(context.membership.role, "workspace:view"))
    return json({ error: "Your role cannot review customer access." }, 403);
  const target = await getDefaultDeploymentTarget(context.organization.id, request.headers);
  if (!target) return json({ error: "No deployment target has been provisioned." }, 404);
  const datasets = (await readLiveCustomerScope(target.project.id, target.target)) ?? [];
  return json({ datasets });
}
