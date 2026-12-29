import { readJson } from "@/lib/http/bounded-body";
import { json, managerRequest } from "@/lib/organizations/access-request";
import {
  groupBodySchema,
  MAX_GROUP_NAME,
  MAX_GROUPS_PER_ORGANIZATION,
} from "@/lib/dashboards/tags";
import {
  DASHBOARD_ACCESS_NOT_IN_PLAN,
  dashboardAccessEnabled,
  MEMBER_GROUPS_NOT_IN_PLAN,
  memberGroupsEnabled,
} from "./access";
import { addGroupMember, createGroup, grantTag, renameGroup } from "./store";

/**
 * What can give access, for Owners and Admins of an organisation with the
 * entitlement: `POST /api/member-groups`, `PUT …/:group`, `…/members/:member`
 * and `…/tags/:tag`. Taking it away is in `lib/dashboards/group-handler.ts`.
 */
export async function handleGroupChange(
  request: Request,
  path: readonly string[],
): Promise<Response> {
  const actor = await managerRequest(request);
  if (actor instanceof Response) return actor;
  const [groupId, kind, id, ...rest] = path;
  // 402 as operations answer it (`PLAN_FEATURE_REQUIRED`), and after the role as they do.
  if (!(await memberGroupsEnabled(actor.organizationId)))
    return json({ error: MEMBER_GROUPS_NOT_IN_PLAN }, 402);
  if (kind === "tags" && !(await dashboardAccessEnabled(actor.organizationId)))
    return json({ error: DASHBOARD_ACCESS_NOT_IN_PLAN }, 402);

  if (rest.length > 0) return json({ error: "Not found." }, 404);
  if (request.method === "PUT" && groupId && kind && id) {
    if (kind === "members")
      return (await addGroupMember(actor, groupId, id))
        ? json({ added: true })
        : json({ error: "That group or member isn't in this organisation." }, 404);
    if (kind === "tags")
      return (await grantTag(actor, id, groupId))
        ? json({ granted: true })
        : json({ error: "That group or tag isn't in this organisation." }, 404);
  }
  const names = request.method === "POST" ? !groupId : Boolean(groupId && !kind);
  if (!names) return json({ error: "Not found." }, 404);
  const body = groupBodySchema.safeParse(await readJson(request));
  if (!body.success)
    return json({ error: `Give the group a name of up to ${MAX_GROUP_NAME} characters.` }, 400);
  const taken = () => json({ error: "Another group has that name." }, 409);
  if (!groupId) {
    const group = await createGroup(actor, body.data.name);
    if (group === "taken") return taken();
    if (group === "full")
      return json(
        { error: `An organisation can have ${MAX_GROUPS_PER_ORGANIZATION} groups.` },
        409,
      );
    return json({ group }, 201);
  }
  const renamed = await renameGroup(actor, groupId, body.data.name);
  if (renamed === null) return json({ error: "Group not found." }, 404);
  return renamed === "taken" ? taken() : json({ name: body.data.name });
}
