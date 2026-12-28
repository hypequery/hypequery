import { NextResponse } from "next/server";
import { z } from "zod";

import { readJson } from "@/lib/http/bounded-body";
import {
  listProjectDatabases,
  saveProjectDatabases,
} from "@/lib/project-connection/connection-service";
import { isSameOriginRequest } from "@/lib/http/same-origin";
import { can } from "@/lib/organizations/capabilities";
import { getOrganizationRequestContext } from "@/lib/organizations/request-context";
import { getDefaultDeploymentTarget } from "@/lib/projects/provisioning";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const noStoreHeaders = { "Cache-Control": "no-store" };
const fail = (error: string, status: number) =>
  NextResponse.json({ error }, { status, headers: noStoreHeaders });

const selectionSchema = z
  .object({
    database: z.string().trim().min(1).max(128),
    databases: z.array(z.string().trim().min(1).max(128)).min(1).max(20),
  })
  .strict();

/**
 * Which databases the saved connection reads (decision 0018), changed with
 * its stored credential: GET lists what its user can see, PUT saves a new
 * selection. Owners and Admins (`connection:manage`) only; the password never
 * leaves the server or is asked for again.
 */
async function authorize(request: Request) {
  const context = await getOrganizationRequestContext(request);
  if (!context) return { error: fail("Select an organisation to continue.", 401) };
  if (!can(context.membership.role, "connection:manage"))
    return { error: fail("Ask an organisation owner or admin to change the databases.", 403) };
  const target = await getDefaultDeploymentTarget(context.organization.id, request.headers);
  if (!target) return { error: fail("Create an organisation deployment target first.", 409) };
  return { context, target };
}

export async function GET(request: Request) {
  const access = await authorize(request);
  if (access.error) return access.error;
  try {
    const outcome = await listProjectDatabases(access.target);
    if (outcome.status === "not-saved") return fail("No connection has been saved.", 404);
    if (outcome.status === "failed") return fail(outcome.error.message, 502);
    return NextResponse.json(outcome.listing, { headers: noStoreHeaders });
  } catch (error) {
    console.error("Could not list the databases.", error);
    return fail("Could not list the databases.", 500);
  }
}

export async function PUT(request: Request) {
  if (!isSameOriginRequest(request)) return fail("Invalid request origin.", 403);
  const access = await authorize(request);
  if (access.error) return access.error;
  const parsed = selectionSchema.safeParse(await readJson(request));
  if (!parsed.success) return fail("Choose at least one database.", 400);
  try {
    const outcome = await saveProjectDatabases(
      {
        organizationId: access.context.organization.id,
        userId: access.context.session.user.id,
        target: access.target,
      },
      parsed.data,
    );
    switch (outcome.status) {
      case "saved":
        return NextResponse.json({ connection: outcome.connection }, { headers: noStoreHeaders });
      case "not-saved":
        return fail("No connection has been saved.", 404);
      case "invalid-databases":
        return fail(outcome.message, 400);
      case "default-database-locked":
      case "upload-connection":
        return fail(outcome.message, 409);
      case "connection-failed":
        return fail(outcome.message, 502);
    }
  } catch (error) {
    console.error(error);
    return fail("Could not save the databases.", 500);
  }
}
