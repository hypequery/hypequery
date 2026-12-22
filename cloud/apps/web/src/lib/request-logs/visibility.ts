import { can } from "@/lib/organizations/capabilities";

/** Request inputs may contain customer data in filter values. */
export function canViewRequestLogBodies(role: string): boolean {
  return can(role, "logs:view-bodies");
}

export function requestLogBodyForViewer(body: unknown, canViewBodies: boolean): unknown | null {
  return canViewBodies ? (body ?? null) : null;
}
