import { revokeTagGrant } from "./tag-store";
import { json, managerRequest } from "@/lib/organizations/access-request";
import { deleteGroup, removeGroupMember } from "./group-store";

/**
 * Taking access away, for Owners and Admins: `DELETE /api/member-groups/:group`,
 * `…/members/:member` and `…/tags/:tag`. None of these can let anyone see more,
 * and none asks for the licence, so access can still be withdrawn once it ends.
 */
export async function handleGroupRemoval(
  request: Request,
  path: readonly string[],
): Promise<Response> {
  const actor = await managerRequest(request);
  if (actor instanceof Response) return actor;
  const [groupId, kind, id, ...rest] = path;
  if (!groupId || rest.length > 0) return json({ error: "Not found." }, 404);
  if (!kind)
    return (await deleteGroup(actor, groupId))
      ? json({ deleted: true })
      : json({ error: "Group not found." }, 404);
  if (kind === "members" && id)
    return (await removeGroupMember(actor, groupId, id))
      ? json({ removed: true })
      : json({ error: "They aren't in this group." }, 404);
  if (kind === "tags" && id)
    return (await revokeTagGrant(actor, id, groupId))
      ? json({ removed: true })
      : json({ error: "The tag isn't limited to this group." }, 404);
  return json({ error: "Not found." }, 404);
}
