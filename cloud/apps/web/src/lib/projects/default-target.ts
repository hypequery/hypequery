import { createHash } from "node:crypto";
import { projectProtocolTarget } from "./protocol-target";

export const DEFAULT_PROJECT = {
  name: "Analytics",
  slug: "analytics",
} as const;

type OrganizationIdentity = {
  id: string;
  slug: string;
};

function normalizedTargetPrefix(slug: string) {
  return (
    slug
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^[^a-z0-9]+/, "")
      .replace(/-+/g, "-")
      .replace(/[-._]+$/, "") || "org"
  );
}

export function defaultProtocolProjectName(
  organization: OrganizationIdentity,
  projectSlug: string = DEFAULT_PROJECT.slug,
) {
  const direct = `${organization.slug}:${projectSlug}`;
  try {
    return projectProtocolTarget(direct).project;
  } catch {
    const identity = createHash("sha256").update(organization.id).digest("hex").slice(0, 10);
    const suffix = `-${identity}:${projectSlug}`;
    const prefix = normalizedTargetPrefix(organization.slug)
      .slice(0, 128 - suffix.length)
      .replace(/[-._]+$/, "");
    return `${prefix || "org"}${suffix}`;
  }
}
