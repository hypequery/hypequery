import { NextResponse } from "next/server";
import { readBoundedBody, RequestBodyTooLargeError } from "@/lib/http/bounded-body";
import { NEEDS_EVERY_DATASET, seesEveryDataset } from "@/lib/dataset-access/member";
import { can } from "@/lib/organizations/capabilities";
import { getOrganizationRequestContext } from "@/lib/organizations/request-context";
import { getDefaultDeploymentTarget } from "@/lib/projects/provisioning";
import { isSameOriginRequest } from "@/lib/http/same-origin";
import { samplePolicySchema, sensitiveName } from "@hypequery/onboard-engine/sample-policy";
import { readSamplePolicy, saveSamplePolicy } from "@/lib/clickhouse/sample-policy-store";
import { getStoredClickHouseConnection } from "@/lib/clickhouse/connection-store";
import { discoverSchema } from "@hypequery/onboard-engine/introspection";
import { queryClickHouse } from "@/lib/clickhouse/test-connection";

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
async function authorize(request: Request) {
  const mutation = request.method !== "GET";
  if (
    !isSameOriginRequest(request) &&
    (mutation || request.headers.get("sec-fetch-site") !== "same-origin")
  )
    return { response: json({ error: "Invalid request origin." }, 403) } as const;
  const context = await getOrganizationRequestContext(request);
  if (!context) return { response: json({ error: "Sign in to continue." }, 401) } as const;
  const canManage = can(context.membership.role, "connection:manage");
  if (!canManage && (mutation || !can(context.membership.role, "deployment:publish")))
    return {
      response: json({ error: "Only admins can manage assistant sample values." }, 403),
    } as const;
  const target = await getDefaultDeploymentTarget(context.organization.id, request.headers);
  if (!target) return { response: json({ error: "Create a project first." }, 404) } as const;
  // The policy names tables and columns.
  if (!(await seesEveryDataset(target.project.id, context.session.user.id)))
    return { response: json({ error: NEEDS_EVERY_DATASET }, 403) } as const;
  return { target, canManage } as const;
}
export async function GET(request: Request) {
  const auth = await authorize(request);
  if (auth.response) return auth.response;
  try {
    return json({
      policy: await readSamplePolicy(auth.target.project.id),
      canManage: auth.canManage,
    });
  } catch {
    return json({ error: "Could not load the sample value setting." }, 500);
  }
}
export async function PATCH(request: Request) {
  const auth = await authorize(request);
  if (auth.response) return auth.response;
  let body: unknown;
  try {
    body = JSON.parse(await readBoundedBody(request, 1_000_000));
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError)
      return json({ error: "Setting is too large." }, 413);
    return json({ error: "Invalid setting." }, 400);
  }
  const parsed = samplePolicySchema.safeParse(body);
  if (!parsed.success) return json({ error: "Choose a valid sample value setting." }, 400);
  try {
    await saveSamplePolicy(auth.target.project.id, parsed.data);
    return json({ policy: parsed.data });
  } catch {
    return json({ error: "Could not save the sample value setting." }, 500);
  }
}
/** Explicit bounded scan; results are for the customer's screen, never a prompt. */
export async function POST(request: Request) {
  const auth = await authorize(request);
  if (auth.response) return auth.response;
  try {
    const creds = await getStoredClickHouseConnection(auth.target.target);
    if (!creds)
      return json({ error: "Save a ClickHouse connection before reviewing columns." }, 409);
    const schema = await discoverSchema(creds, queryClickHouse);
    return json({
      columns: schema.tables.flatMap((table) =>
        table.columns.map((column) => ({
          table: table.name,
          column: column.name,
          detected: sensitiveName(column.name) || Boolean(column.stats?.patterns?.length),
          patterns: column.stats?.patterns ?? [],
          samples: column.stats?.samples ?? [],
          sampled: Boolean(column.stats),
        })),
      ),
      truncated: schema.truncated,
    });
  } catch {
    return json(
      { error: "Could not inspect columns. Check the saved connection and try again." },
      502,
    );
  }
}
