export type OrganizationAccessPolicy = {
  inviteMode: "any-email" | "approved-domains";
  approvedDomains: string[];
};

export const DEFAULT_ORGANIZATION_ACCESS_POLICY: OrganizationAccessPolicy = {
  inviteMode: "any-email",
  approvedDomains: [],
};

export function normalizeDomain(value: string) {
  return value.trim().toLowerCase().replace(/^@/, "").replace(/\.$/, "");
}

export function isValidDomain(value: string) {
  return /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(value);
}

export function parseOrganizationAccessPolicy(metadata: unknown): OrganizationAccessPolicy {
  try {
    const value = typeof metadata === "string" ? JSON.parse(metadata) : metadata;
    if (!value || typeof value !== "object") {
      return DEFAULT_ORGANIZATION_ACCESS_POLICY;
    }

    const accessPolicy = (value as { accessPolicy?: unknown }).accessPolicy;
    if (!accessPolicy || typeof accessPolicy !== "object") {
      return DEFAULT_ORGANIZATION_ACCESS_POLICY;
    }

    const candidate = accessPolicy as {
      inviteMode?: unknown;
      approvedDomains?: unknown;
    };
    const approvedDomains = Array.isArray(candidate.approvedDomains)
      ? [
          ...new Set(
            candidate.approvedDomains
              .filter((domain): domain is string => typeof domain === "string")
              .map(normalizeDomain)
              .filter(isValidDomain),
          ),
        ]
      : [];

    return {
      inviteMode: candidate.inviteMode === "approved-domains" ? "approved-domains" : "any-email",
      approvedDomains,
    };
  } catch {
    return DEFAULT_ORGANIZATION_ACCESS_POLICY;
  }
}

export function canInviteEmail(email: string, policy: OrganizationAccessPolicy) {
  if (policy.inviteMode === "any-email") return true;
  const parts = email.trim().toLowerCase().split("@");
  if (parts.length !== 2 || !parts[0]) return false;
  const domain = normalizeDomain(parts[1]!);
  return domain.length > 0 && policy.approvedDomains.includes(domain);
}

export function mergeOrganizationAccessPolicy(metadata: unknown, policy: OrganizationAccessPolicy) {
  let current: Record<string, unknown> = {};
  try {
    const value = typeof metadata === "string" ? JSON.parse(metadata) : metadata;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      current = value as Record<string, unknown>;
    }
  } catch {
    // Invalid legacy metadata is replaced with a valid object.
  }

  return { ...current, accessPolicy: policy };
}
