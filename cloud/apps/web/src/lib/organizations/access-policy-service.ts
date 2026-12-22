import { eq } from "drizzle-orm";

import { db } from "@/db";
import { organization } from "@/db/schema";
import {
  isValidDomain,
  mergeOrganizationAccessPolicy,
  normalizeDomain,
  parseOrganizationAccessPolicy,
  type OrganizationAccessPolicy,
} from "./access-policy";

export type AccessPolicyOutcome =
  | { readonly status: "saved"; readonly policy: OrganizationAccessPolicy }
  | { readonly status: "no-domains" };

/** The organisation's invite policy, normalised; for the Members page and the registry. */
export async function saveOrganizationAccessPolicy(
  organizationId: string,
  input: {
    readonly inviteMode: OrganizationAccessPolicy["inviteMode"];
    readonly approvedDomains: readonly string[];
  },
): Promise<AccessPolicyOutcome> {
  const policy: OrganizationAccessPolicy = {
    inviteMode: input.inviteMode,
    approvedDomains: [...new Set(input.approvedDomains.map(normalizeDomain).filter(isValidDomain))],
  };
  if (policy.inviteMode === "approved-domains" && policy.approvedDomains.length === 0) {
    return { status: "no-domains" };
  }
  const rows = await db
    .select({ metadata: organization.metadata })
    .from(organization)
    .where(eq(organization.id, organizationId))
    .limit(1);
  const metadata = mergeOrganizationAccessPolicy(rows[0]?.metadata ?? null, policy);
  await db
    .update(organization)
    .set({ metadata: JSON.stringify(metadata) })
    .where(eq(organization.id, organizationId));
  return { status: "saved", policy };
}

export async function readOrganizationAccessPolicy(
  organizationId: string,
): Promise<OrganizationAccessPolicy> {
  const rows = await db
    .select({ metadata: organization.metadata })
    .from(organization)
    .where(eq(organization.id, organizationId))
    .limit(1);
  return parseOrganizationAccessPolicy(rows[0]?.metadata ?? null);
}
