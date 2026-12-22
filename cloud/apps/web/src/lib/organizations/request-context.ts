import { cache } from "react";
import { and, eq } from "drizzle-orm";

import { auth } from "@/auth";
import { db } from "@/db";
import { member } from "@/db/schema";

// React cache lives for one server render. Key by values because callers clone
// Headers; include every header so auth/organization selection cannot collide.
function requestKey(headers: Headers) {
  return JSON.stringify(Array.from(headers.entries()).sort(([a], [b]) => a.localeCompare(b)));
}
const readSession = cache((key: string) =>
  auth.api.getSession({ headers: new Headers(JSON.parse(key)) }),
);
export function getRequestSession(headers: Headers) {
  return readSession(requestKey(headers));
}
const readOrganizationContext = cache(async (key: string) => {
  const headers = new Headers(JSON.parse(key));
  const session = await readSession(key);
  if (!session?.user) return null;

  const organization = await auth.api.getFullOrganization({ headers }).catch(() => null);
  if (!organization) return null;

  const memberships = await db
    .select({ role: member.role })
    .from(member)
    .where(and(eq(member.organizationId, organization.id), eq(member.userId, session.user.id)))
    .limit(1);
  const membership = memberships[0];
  if (!membership) return null;

  return { session, organization, membership };
});
export function getOrganizationContext(headers: Headers) {
  return readOrganizationContext(requestKey(headers));
}

export async function getOrganizationRequestContext(request: Request) {
  return getOrganizationContext(request.headers);
}
