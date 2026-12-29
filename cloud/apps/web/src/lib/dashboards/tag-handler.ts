import { readJson } from "@/lib/http/bounded-body";
import { json, managerRequest, memberRequest } from "@/lib/organizations/access-request";
import { can } from "@/lib/organizations/capabilities";
import { createTag, deleteTag, listTags, renameTag, unrestrictTag } from "./tag-store";
import { MAX_TAG_NAME, MAX_TAGS_PER_ORGANIZATION, tagBodySchema } from "./tags";

const NAME = `Give the tag a name of up to ${MAX_TAG_NAME} characters.`;
// The same whether or not the member may see the tag that has the name.
const TAKEN = "That name isn't available. Pick the tag if it's listed, or choose another name.";

/**
 * The organisation's dashboard tags, `/api/dashboard-tags`. Anyone who keeps
 * dashboards lists and makes them; Owners and Admins rename and delete them, and
 * open a limited one to everyone (`DELETE …/:tag/restriction`). Free, so nothing
 * here asks for the licence; limiting a tag is in `ee/dashboard-access`.
 */
export async function handleTagsRequest(
  request: Request,
  path: readonly string[],
): Promise<Response> {
  const [tagId, action, ...rest] = path;
  if (!tagId) {
    const member = await memberRequest(request);
    if (member instanceof Response) return member;
    if (!can(member.role, "chat:ask"))
      return json({ error: "Your role cannot see dashboards." }, 403);
    if (request.method === "GET") return json({ tags: await listTags(member) });
    if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
    const body = tagBodySchema.safeParse(await readJson(request));
    if (!body.success) return json({ error: NAME }, 400);
    const tag = await createTag(member, body.data.name);
    if (tag === "taken") return json({ error: TAKEN }, 409);
    if (tag === "full")
      return json({ error: `An organisation can have ${MAX_TAGS_PER_ORGANIZATION} tags.` }, 409);
    return json({ tag }, 201);
  }

  const actor = await managerRequest(request);
  if (actor instanceof Response) return actor;
  const notFound = () => json({ error: "Tag not found." }, 404);
  if (rest.length > 0) return notFound();
  if (action === "restriction") {
    if (request.method !== "DELETE") return json({ error: "Method not allowed." }, 405);
    return (await unrestrictTag(actor, tagId)) ? json({ restricted: false }) : notFound();
  }
  if (action) return notFound();
  if (request.method === "PUT") {
    const body = tagBodySchema.safeParse(await readJson(request));
    if (!body.success) return json({ error: NAME }, 400);
    const result = await renameTag(actor, tagId, body.data.name);
    if (result === null) return notFound();
    if (result === "taken") return json({ error: "Another tag has that name." }, 409);
    return json({ name: body.data.name });
  }
  if (request.method !== "DELETE") return json({ error: "Method not allowed." }, 405);
  const result = await deleteTag(actor, tagId);
  if (result === null) return notFound();
  if (result === "restricted")
    return json(
      {
        error:
          "This tag is limited to groups. Open it to everyone first: deleting it would show its dashboards to the whole project.",
      },
      409,
    );
  return json({ deleted: true });
}
