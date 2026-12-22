import { SLUG_PATTERN } from "@/lib/organizations/slug";

/**
 * The workspace slug chosen on the first setup step. It is both the
 * organisation slug and the first project's customer hostname label
 * (`<slug>.<customer domain>`), so it follows the slug pattern and fits one DNS
 * label. Pure, so the form and the server share it.
 */
export const WORKSPACE_SLUG_MIN = 3;
export const WORKSPACE_SLUG_MAX = 63;

/** Hostnames we keep for ourselves. */
export const RESERVED_WORKSPACE_SLUGS: ReadonlySet<string> = new Set([
  "admin",
  "api",
  "app",
  "auth",
  "blog",
  "cdn",
  "cloud",
  "dashboard",
  "docs",
  "embed",
  "gateway",
  "help",
  "hypequery",
  "login",
  "mail",
  "mcp",
  "status",
  "support",
  "www",
]);

export function slugify(value: string) {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, WORKSPACE_SLUG_MAX)
    .replace(/-+$/g, "");
}

/** The slug prefilled from the names: the organisation's alone reads best. */
export function suggestWorkspaceSlug(organisationName: string, projectName = "") {
  return slugify(organisationName) || slugify(projectName);
}

/** A short reason the slug can't be used, or null when its shape is fine. */
export function workspaceSlugProblem(slug: string): string | null {
  if (!slug) return "Enter a URL.";
  if (slug.length < WORKSPACE_SLUG_MIN) return `Use at least ${WORKSPACE_SLUG_MIN} characters.`;
  if (slug.length > WORKSPACE_SLUG_MAX) return `Use ${WORKSPACE_SLUG_MAX} characters or fewer.`;
  if (!SLUG_PATTERN.test(slug)) return "Use lowercase letters, numbers and single hyphens.";
  if (RESERVED_WORKSPACE_SLUGS.has(slug)) return "That URL is reserved.";
  return null;
}

export const WORKSPACE_SLUG_TAKEN = "That URL is taken.";
