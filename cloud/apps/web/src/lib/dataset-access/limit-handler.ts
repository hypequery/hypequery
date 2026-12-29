import { json } from "@/lib/organizations/access-request";
import { projectManagerRequest } from "./limit-request";
import { removeDatasetLimit, revokeDatasetGrant } from "./limit-store";

/**
 * For Owners and Admins, with or without a licence:
 * `DELETE /api/dataset-limits/:limit/groups/:group` takes access away, and
 * `DELETE /api/dataset-limits/:limit` opens the dataset to everyone on purpose.
 */
export async function handleLimitRemoval(
  request: Request,
  path: readonly string[],
): Promise<Response> {
  const manager = await projectManagerRequest(request);
  if (manager instanceof Response) return manager;
  const [limitId, kind, groupId, ...rest] = path;
  if (!limitId || rest.length > 0) return json({ error: "Not found." }, 404);
  if (!kind)
    return (await removeDatasetLimit(manager.actor, limitId))
      ? json({ removed: true })
      : json({ error: "This project has no such limit." }, 404);
  if (kind === "groups" && groupId)
    return (await revokeDatasetGrant(manager.actor, limitId, groupId))
      ? json({ removed: true })
      : json({ error: "The dataset isn't open to this group." }, 404);
  return json({ error: "Not found." }, 404);
}
