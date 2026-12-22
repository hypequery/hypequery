import { randomUUID } from "node:crypto";

const DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * A project's customer hostname label. Allocate once; later display-name or
 * slug changes leave the address intact.
 */
export function createEndpointSlug(
  organizationSlug: string,
  projectSlug: string,
  collision = false,
  id = randomUUID(),
) {
  const suffix = id.replaceAll("-", "").toLowerCase();
  if (!/^[a-f0-9]{32}$/.test(suffix)) throw new Error("A UUID is required.");
  const prefix =
    `${organizationSlug}-${projectSlug}`
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, collision ? 54 : 63)
      .replace(/-+$/g, "") || "project";
  return collision ? `${prefix}-${suffix.slice(0, 8)}` : prefix;
}

export function isEndpointSlug(value: string) {
  return DNS_LABEL.test(value);
}
