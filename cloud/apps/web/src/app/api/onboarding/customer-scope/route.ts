import { NextResponse } from "next/server";
import { z } from "zod";

import { readActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import {
  contractCustomerScope,
  unsettledCustomerScope,
} from "@/lib/customer-access/contract-customer-scope";
import { NEEDS_EVERY_DATASET, seesEveryDataset } from "@/lib/dataset-access/member";
import { readJson } from "@/lib/http/bounded-body";
import { isSameOriginRequest } from "@/lib/http/same-origin";
import {
  confirmSharedDataset,
  readSharedDatasets,
} from "@/lib/customer-access/shared-datasets-store";
import { can } from "@/lib/organizations/capabilities";
import { getOrganizationRequestContext } from "@/lib/organizations/request-context";
import { getDefaultDeploymentTarget } from "@/lib/projects/provisioning";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const noStore = { "Cache-Control": "no-store" };
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: noStore });
const bodySchema = z.object({ dataset: z.string().min(1).max(128) }).strict();

async function resolve(request: Request, capability: "workspace:view" | "deployment:publish") {
  const context = await getOrganizationRequestContext(request);
  if (!context) return { response: json({ error: "Select an organisation to continue." }, 401) };
  if (!can(context.membership.role, capability))
    return { response: json({ error: "Your role cannot review customer access." }, 403) };
  const target = await getDefaultDeploymentTarget(context.organization.id, request.headers);
  if (!target)
    return { response: json({ error: "No deployment target has been provisioned." }, 404) };
  // Flags are found across the whole model.
  if (!(await seesEveryDataset(target.project.id, context.session.user.id)))
    return { response: json({ error: NEEDS_EVERY_DATASET }, 403) };
  return { context, target };
}

async function scopes(target: NonNullable<Awaited<ReturnType<typeof getDefaultDeploymentTarget>>>) {
  const [active, shared] = await Promise.all([
    readActiveDeploymentContract(target.target),
    readSharedDatasets(target.project.id),
  ]);
  if (!active) return null;
  return contractCustomerScope(active.deployment, shared);
}

/** Each live dataset's customer scope, and which flagged ones nobody has settled. */
export async function GET(request: Request) {
  const resolved = await resolve(request, "workspace:view");
  if (resolved.response) return resolved.response;
  const datasets = await scopes(resolved.target);
  if (!datasets) return json({ live: false, datasets: [], unsettled: 0 });
  return json({ live: true, datasets, unsettled: unsettledCustomerScope(datasets).length });
}

/** A member confirms a flagged dataset is the same for every customer. */
export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return json({ error: "Invalid request origin." }, 403);
  const resolved = await resolve(request, "deployment:publish");
  if (resolved.response) return resolved.response;
  const body = bodySchema.safeParse(await readJson(request));
  if (!body.success) return json({ error: "Name the dataset to confirm." }, 400);
  const scope = (await scopes(resolved.target))?.find((item) => item.dataset === body.data.dataset);
  // Only a dataset flagged in the live release can be confirmed, for the column it was flagged by.
  if (!scope?.candidate) return json({ error: "That dataset has nothing to confirm." }, 409);
  await confirmSharedDataset({
    projectId: resolved.target.project.id,
    dataset: scope.dataset,
    column: scope.candidate,
    userId: resolved.context.session.user.id,
  });
  const datasets = (await scopes(resolved.target)) ?? [];
  return json({ live: true, datasets, unsettled: unsettledCustomerScope(datasets).length });
}
