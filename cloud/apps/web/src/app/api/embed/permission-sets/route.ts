import { embedPermissionSetInputSchema } from "@/lib/embed-access/schemas";
import {
  EmbedAccessConflictError,
  createEmbedPermissionSet,
  listEmbedPermissionSets,
} from "@/lib/embed-access/store";
import { NEEDS_EVERY_DATASET, seesEveryDataset } from "@/lib/dataset-access/member";
import { embedJson, embedRequestContext, readEmbedJson } from "@/lib/embed-access/route-context";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  const context = await embedRequestContext(request, "view");
  if (context instanceof Response) return context;
  // A set lists datasets and fields by name.
  if (!(await seesEveryDataset(context.projectId, context.userId)))
    return embedJson({ error: NEEDS_EVERY_DATASET }, 403);
  try {
    return embedJson({ permissionSets: await listEmbedPermissionSets(context.projectId) });
  } catch {
    return embedJson({ error: "Could not load permission sets." }, 500);
  }
}

export async function POST(request: Request) {
  const context = await embedRequestContext(request, "manage");
  if (context instanceof Response) return context;
  const body = await readEmbedJson(request);
  if (body instanceof Response) return body;
  const parsed = embedPermissionSetInputSchema.safeParse(body);
  if (!parsed.success) return embedJson({ error: "Enter a valid permission set." }, 400);
  try {
    const permissionSet = await createEmbedPermissionSet(context.projectId, parsed.data);
    return embedJson({ permissionSet }, 201);
  } catch (error) {
    if (error instanceof EmbedAccessConflictError) {
      return embedJson({ error: "A permission set with that name already exists." }, 409);
    }
    return embedJson({ error: "Could not create the permission set." }, 500);
  }
}
