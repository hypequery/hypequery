import { NextResponse } from "next/server";
import { z } from "zod";

import { MAX_MAX_QUERY_SECONDS, MIN_MAX_QUERY_SECONDS } from "@hypequery-app/execution-contract";
import { clickHouseConnectionSchema } from "@hypequery/onboard-engine/connection-input";
import {
  readProjectConnection,
  saveProjectConnection,
  saveProjectQueryTime,
  type ProjectConnection,
} from "@/lib/project-connection/connection-service";
import { isSameOriginRequest } from "@/lib/http/same-origin";
import { getOrganizationRequestContext } from "@/lib/organizations/request-context";
import { getDefaultDeploymentTarget } from "@/lib/projects/provisioning";
import { can } from "@/lib/organizations/capabilities";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const noStoreHeaders = { "Cache-Control": "no-store" };

function response(connection: ProjectConnection) {
  return NextResponse.json({ connection }, { headers: noStoreHeaders });
}

export async function GET(request: Request) {
  const context = await getOrganizationRequestContext(request);
  if (!context) {
    return NextResponse.json(
      { error: "Select an organisation to continue." },
      { status: 401, headers: noStoreHeaders },
    );
  }

  // Host, database and username: for members who see the workspace, as v1 `connections.get`.
  if (!can(context.membership.role, "workspace:view")) {
    return NextResponse.json(
      { error: "Your role cannot view the connection." },
      { status: 403, headers: noStoreHeaders },
    );
  }

  const target = await getDefaultDeploymentTarget(context.organization.id, request.headers);
  if (!target) {
    return NextResponse.json(
      { error: "Create an organisation deployment target first." },
      { status: 409, headers: noStoreHeaders },
    );
  }

  try {
    const connection = await readProjectConnection(context.organization.id, target);
    if (!connection) {
      return NextResponse.json(
        { error: "No ClickHouse connection has been saved." },
        { status: 404, headers: noStoreHeaders },
      );
    }
    return response(connection);
  } catch (error) {
    console.error("Could not read the ClickHouse connection.", error);
    return NextResponse.json(
      { error: "Could not read the ClickHouse connection." },
      { status: 500, headers: noStoreHeaders },
    );
  }
}

export async function POST(request: Request) {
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
  if (!can(context.membership.role, "connection:manage")) {
    return NextResponse.json(
      {
        error: "Ask an organisation owner or admin to update this connection.",
      },
      { status: 403, headers: noStoreHeaders },
    );
  }

  const target = await getDefaultDeploymentTarget(context.organization.id, request.headers);
  if (!target) {
    return NextResponse.json(
      { error: "Create an organisation deployment target first." },
      { status: 409, headers: noStoreHeaders },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid connection details." },
      { status: 400, headers: noStoreHeaders },
    );
  }
  const parsed = clickHouseConnectionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Check the host, database, username, and password." },
      { status: 400, headers: noStoreHeaders },
    );
  }

  try {
    const outcome = await saveProjectConnection(
      { organizationId: context.organization.id, userId: context.session.user.id, target },
      parsed.data,
      // Decision 0023: replacing uploaded files only with the member's confirmation.
      {
        switchFromUpload:
          typeof body === "object" &&
          body !== null &&
          (body as { switchFromUpload?: unknown }).switchFromUpload === true,
      },
    );
    switch (outcome.status) {
      case "saved":
        return response(outcome.connection);
      case "invalid-databases":
        return NextResponse.json(
          { error: outcome.message },
          { status: 400, headers: noStoreHeaders },
        );
      case "default-database-locked":
      case "upload-connection":
        return NextResponse.json(
          { error: outcome.message },
          { status: 409, headers: noStoreHeaders },
        );
      case "connection-failed":
        return NextResponse.json(
          { error: outcome.message },
          { status: 502, headers: noStoreHeaders },
        );
    }
  } catch (error) {
    console.error(error);
    return NextResponse.json(
      { error: "Could not save the ClickHouse connection." },
      { status: 500, headers: noStoreHeaders },
    );
  }
}

const queryTimeSchema = z
  .object({
    // Null is the default (30 s).
    maxQuerySeconds: z
      .number()
      .int()
      .min(MIN_MAX_QUERY_SECONDS)
      .max(MAX_MAX_QUERY_SECONDS)
      .nullable(),
  })
  .strict();

/**
 * Changes the connection's maximum query time without touching its
 * credentials (Settings › Connection). Owners and Admins only, as for any
 * connection change, and audited.
 */
export async function PATCH(request: Request) {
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
  if (!can(context.membership.role, "connection:manage")) {
    return NextResponse.json(
      { error: "Ask an organisation owner or admin to change the maximum query time." },
      { status: 403, headers: noStoreHeaders },
    );
  }
  const parsed = queryTimeSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: `Choose a maximum query time from ${MIN_MAX_QUERY_SECONDS} to ${MAX_MAX_QUERY_SECONDS} seconds.`,
      },
      { status: 400, headers: noStoreHeaders },
    );
  }
  const target = await getDefaultDeploymentTarget(context.organization.id, request.headers);
  if (!target) {
    return NextResponse.json(
      { error: "Create an organisation deployment target first." },
      { status: 409, headers: noStoreHeaders },
    );
  }
  try {
    const outcome = await saveProjectQueryTime(
      { organizationId: context.organization.id, userId: context.session.user.id, target },
      parsed.data.maxQuerySeconds,
    );
    if (outcome.status === "saved") {
      return NextResponse.json(
        { maxQuerySeconds: outcome.maxQuerySeconds },
        { headers: noStoreHeaders },
      );
    }
    return NextResponse.json({ error: outcome.message }, { status: 409, headers: noStoreHeaders });
  } catch (error) {
    console.error(error);
    return NextResponse.json(
      { error: "Could not save the maximum query time." },
      { status: 500, headers: noStoreHeaders },
    );
  }
}
