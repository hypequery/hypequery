import { NextResponse } from "next/server";

import { readJson } from "@/lib/http/bounded-body";
import { isSameOriginRequest } from "@/lib/http/same-origin";
import { parseOrganizationAccessPolicy } from "@/lib/organizations/access-policy";
import { saveOrganizationAccessPolicy } from "@/lib/organizations/access-policy-service";
import { getOrganizationRequestContext } from "@/lib/organizations/request-context";
import { can } from "@/lib/organizations/capabilities";

const NO_STORE = { "Cache-Control": "no-store" };

export async function GET(request: Request) {
  const context = await getOrganizationRequestContext(request);
  if (!context) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401, headers: NO_STORE });
  }
  // The invite policy and approved domains: Owners and Admins, as v1 `org.accessPolicy`.
  if (!can(context.membership.role, "organization:manage")) {
    return NextResponse.json({ error: "Forbidden." }, { status: 403, headers: NO_STORE });
  }

  return NextResponse.json(
    { policy: parseOrganizationAccessPolicy(context.organization.metadata) },
    { headers: NO_STORE },
  );
}

export async function PUT(request: Request) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json(
      { error: "Invalid request origin." },
      { status: 403, headers: NO_STORE },
    );
  }

  const context = await getOrganizationRequestContext(request);
  if (!context) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401, headers: NO_STORE });
  }
  if (!can(context.membership.role, "organization:manage")) {
    return NextResponse.json({ error: "Forbidden." }, { status: 403, headers: NO_STORE });
  }

  const body = (await readJson(request)) as {
    inviteMode?: unknown;
    approvedDomains?: unknown;
  } | null;
  if (
    !body ||
    (body.inviteMode !== "any-email" && body.inviteMode !== "approved-domains") ||
    !Array.isArray(body.approvedDomains)
  ) {
    return NextResponse.json(
      { error: "Invalid access policy." },
      { status: 400, headers: NO_STORE },
    );
  }

  const saved = await saveOrganizationAccessPolicy(context.organization.id, {
    inviteMode: body.inviteMode,
    approvedDomains: body.approvedDomains.filter(
      (domain): domain is string => typeof domain === "string",
    ),
  });
  if (saved.status === "no-domains") {
    return NextResponse.json(
      { error: "Add at least one approved domain." },
      { status: 400, headers: NO_STORE },
    );
  }
  return NextResponse.json({ policy: saved.policy }, { headers: NO_STORE });
}
