import { NextResponse } from "next/server";
import { z } from "zod";

import { userActor } from "@/lib/audit/events";
import { recordAuditEvent } from "@/lib/audit/store";
import {
  markUnboundedChecksAsked,
  readUnboundedChecksState,
  recordUnboundedChecksConsent,
} from "@/lib/clickhouse/connection-store";
import { readJson } from "@/lib/http/bounded-body";
import { isSameOriginRequest } from "@/lib/http/same-origin";
import { can } from "@/lib/organizations/capabilities";
import { getOrganizationRequestContext } from "@/lib/organizations/request-context";
import { getDefaultDeploymentTarget } from "@/lib/projects/provisioning";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const noStore = { "Cache-Control": "no-store" };
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: noStore });

const bodySchema = z.object({ answer: z.enum(["allow", "decline"]) });

type Scope =
  | { readonly error: NextResponse }
  | {
      readonly context: NonNullable<Awaited<ReturnType<typeof getOrganizationRequestContext>>>;
      readonly target: NonNullable<Awaited<ReturnType<typeof getDefaultDeploymentTarget>>>;
    };

async function scope(request: Request): Promise<Scope> {
  const context = await getOrganizationRequestContext(request);
  if (!context) return { error: json({ error: "Select an organisation to continue." }, 401) };
  const target = await getDefaultDeploymentTarget(context.organization.id, request.headers);
  if (!target) return { error: json({ error: "Create a project first." }, 409) };
  return { context, target };
}

/**
 * Item 22: whether checks may run on the project's own ClickHouse user although
 * its profile sets no limits, and whether the setup chat has asked. Null for an
 * upload project: hypequery limits those readers and always runs checks.
 */
export async function GET(request: Request) {
  const found = await scope(request);
  if ("error" in found) return found.error;
  if (!can(found.context.membership.role, "workspace:view"))
    return json({ error: "Your role cannot view the connection." }, 403);
  return json({ state: await readUnboundedChecksState(found.target.project.id) });
}

/**
 * `allow` (Owners and Admins): checks run on this connection from now on, as
 * narrow as ever, until its credentials change. `decline`: the chat stops asking.
 */
export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return json({ error: "Invalid request origin." }, 403);
  const found = await scope(request);
  if ("error" in found) return found.error;
  const { context, target } = found;
  const parsed = bodySchema.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: "Choose whether to run checks." }, 400);

  if (parsed.data.answer === "decline") {
    if (!can(context.membership.role, "deployment:publish"))
      return json({ error: "You can't change this project's checks." }, 403);
    await markUnboundedChecksAsked(target.project.id);
    return json({ state: await readUnboundedChecksState(target.project.id) });
  }

  if (!can(context.membership.role, "connection:manage"))
    return json({ error: "Ask an organisation owner or admin to run checks anyway." }, 403);
  const consent = await recordUnboundedChecksConsent(target.project.id, context.session.user.id);
  if (!consent)
    return json({ error: "This project has no ClickHouse connection of its own." }, 409);
  await recordAuditEvent({
    organizationId: context.organization.id,
    projectId: target.project.id,
    actor: userActor(context.session.user.id),
    action: "connection.unbounded_checks_allowed",
    targetType: "clickhouse_connection",
    targetId: target.project.id,
    metadata: { identity: consent.identity },
  });
  return json({ state: { allowed: true, asked: true } });
}
