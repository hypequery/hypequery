import { isOrganizationCreator } from "@/ee/organization-creators/creators";
import { serverEnvironment } from "@/lib/config/server-environment";

export const ORGANIZATION_CREATION_REFUSED =
  "You can't create an organisation on this instance. Ask whoever runs it, or ask an organisation's owner or admin to invite you.";

/**
 * Whether this account may create an organisation: anyone signed in, unless
 * the instance limits it (`HYPEQUERY_ALLOWED_ORG_CREATORS`, an enterprise
 * feature checked at boot).
 *
 * Enforced in Better Auth's own create endpoint (`allowUserToCreateOrganization`
 * in `auth.ts`), which every way of creating one goes through. Headless init
 * acts for the operator, with no session, and is not limited.
 */
export function mayCreateOrganization(user: {
  readonly email: string;
  readonly emailVerified: boolean;
}): boolean {
  const creators = serverEnvironment().organizationCreators;
  return creators === null || isOrganizationCreator(creators, user);
}
