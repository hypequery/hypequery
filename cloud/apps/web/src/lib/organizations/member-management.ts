import { canAssignRole, ROLES, type Role } from "./capabilities";

/**
 * What the signed-in member may do to another member on the Members page.
 *It mirrors what Better Auth enforces on the server, so the page never
 * offers a change the server would refuse: only an owner may give or take the
 * owner role, and nobody changes or removes themselves here (leaving is a
 * separate action, and it keeps the last owner from locking the organisation).
 */
export type MemberActions = {
  readonly roles: readonly Role[];
  readonly canChangeRole: boolean;
  readonly canRemove: boolean;
};

const NONE: MemberActions = { roles: [], canChangeRole: false, canRemove: false };

export function memberActions(
  viewer: { readonly userId: string; readonly role: string },
  member: { readonly userId: string; readonly role: string },
): MemberActions {
  if (viewer.userId === member.userId) return NONE;
  const viewerIsOwner = viewer.role === "owner";
  if (!viewerIsOwner && viewer.role !== "admin") return NONE;
  if (member.role === "owner" && !viewerIsOwner) return NONE;
  const roles = ROLES.filter((role) => canAssignRole(role) && (role !== "owner" || viewerIsOwner));
  return { roles, canChangeRole: roles.length > 1, canRemove: true };
}
