import { hasEntitlement } from "@/lib/entitlements/entitlements";
import { isHostedCloud } from "@/lib/entitlements/instance";
import { LICENSE_KEY_VARIABLE, licenseStatus } from "@/lib/entitlements/license";

type Environment = Readonly<Record<string, string | undefined>>;

export const ORGANIZATION_CREATORS_VARIABLE = "HYPEQUERY_ALLOWED_ORG_CREATORS";
/** The whole value, for an instance where nobody creates organisations in the app. */
const NOBODY = "none";
const EMAIL = /^[^@\s,<>]+@[^@\s,<>]+\.[^@\s,<>]+$/;

/** Who may create an organisation: lowercased addresses. Empty means nobody. */
export type OrganizationCreators = readonly string[];

/**
 * `HYPEQUERY_ALLOWED_ORG_CREATORS`, or null when it is unset and anyone signed
 * in may create an organisation. Problems are appended to `errors` and stop
 * the boot.
 *
 * It needs a licence that includes it, but not one still in force: a lapse
 * must never widen who may create organisations, so the list outlives the
 * licence. With no key at all the instance doesn't start, rather than run with
 * a limit its operator believes in and it doesn't apply.
 */
export function parseOrganizationCreators(
  environment: Environment,
  errors: string[],
): OrganizationCreators | null {
  const raw = environment[ORGANIZATION_CREATORS_VARIABLE]?.trim();
  if (!raw) return null;
  if (isHostedCloud(environment)) {
    errors.push(
      `${ORGANIZATION_CREATORS_VARIABLE} is for self-hosted instances: unset it or HYPEQUERY_CLOUD_REGION.`,
    );
    return null;
  }

  const license = licenseStatus(environment);
  // A key we didn't sign is reported by `licenseProblem`.
  if (
    license.status === "none" ||
    ("license" in license && !hasEntitlement(license.license.plan, "organization-creation-limits"))
  ) {
    errors.push(
      `${ORGANIZATION_CREATORS_VARIABLE} needs an enterprise licence (${LICENSE_KEY_VARIABLE}). An ended one is enough to keep the limit. Without one, unset it: anyone signed in can then create an organisation.`,
    );
  }

  if (raw.toLowerCase() === NOBODY) return [];
  const emails = raw
    .split(",")
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean);
  if (emails.length === 0 || emails.some((email) => !EMAIL.test(email))) {
    errors.push(
      `${ORGANIZATION_CREATORS_VARIABLE} must list email addresses, comma-separated, or be "${NOBODY}".`,
    );
  }
  return [...new Set(emails)];
}

/**
 * Whether the list lets this account create an organisation. An address nobody
 * proved doesn't count: without mail, anyone can sign up with someone else's.
 */
export function isOrganizationCreator(
  creators: OrganizationCreators,
  user: { readonly email: string; readonly emailVerified: boolean },
): boolean {
  return user.emailVerified && creators.includes(user.email.trim().toLowerCase());
}

/** What start-up prints about the limit. */
export function organizationCreatorsNotice(
  creators: OrganizationCreators,
  { mail }: { readonly mail: boolean },
): string {
  if (creators.length === 0) {
    return `Nobody can create an organisation in the app (${ORGANIZATION_CREATORS_VARIABLE}). HYPEQUERY_INIT_* can still create one.`;
  }
  const limit = `Only ${creators.length} listed ${creators.length === 1 ? "address" : "addresses"} can create an organisation (${ORGANIZATION_CREATORS_VARIABLE}), once verified.`;
  return mail
    ? limit
    : `${limit} This instance has no mail, so an account someone creates with a password is never verified: use a sign-in provider that verifies addresses, or create the organisation with HYPEQUERY_INIT_*.`;
}
