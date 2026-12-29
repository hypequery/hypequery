import { isSameOriginRequest } from "@/lib/http/same-origin";
import { can } from "@/lib/organizations/capabilities";
import { getOrganizationRequestContext } from "@/lib/organizations/request-context";

/** A signed-in member, in the organisation they have open. */
export type OrganizationMember = {
  readonly organizationId: string;
  readonly userId: string;
};

export const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

/** The signed-in member making a same-origin request, or why not. */
export async function memberRequest(
  request: Request,
): Promise<(OrganizationMember & { readonly role: string }) | Response> {
  const sameOrigin =
    isSameOriginRequest(request) ||
    (request.method === "GET" && request.headers.get("sec-fetch-site") === "same-origin");
  if (!sameOrigin) return json({ error: "Invalid request origin." }, 403);
  const context = await getOrganizationRequestContext(request);
  if (!context) return json({ error: "Select an organisation to continue." }, 401);
  return {
    organizationId: context.organization.id,
    userId: context.session.user.id,
    role: context.membership.role,
  };
}

/** The same, for a request only an Owner or Admin may make. */
export async function managerRequest(request: Request): Promise<OrganizationMember | Response> {
  const member = await memberRequest(request);
  if (member instanceof Response) return member;
  if (!can(member.role, "organization:manage"))
    return json({ error: "Ask an organisation owner or admin to change this." }, 403);
  return { organizationId: member.organizationId, userId: member.userId };
}
