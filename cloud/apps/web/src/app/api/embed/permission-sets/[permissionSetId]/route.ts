import { NEEDS_EVERY_DATASET, seesEveryDataset } from "@/lib/dataset-access/member";
import { z } from "zod";
import { embedPermissionSetUpdateSchema } from "@/lib/embed-access/schemas";
import {
  deleteEmbedPermissionSet,
  readEmbedPermissionSet,
  updateEmbedPermissionSet,
} from "@/lib/embed-access/store";
import { embedJson, embedRequestContext, readEmbedJson } from "@/lib/embed-access/route-context";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Context = { params: Promise<{ permissionSetId: string }> };
const idSchema = z.string().uuid();
const notFound = () => embedJson({ error: "Permission set not found." }, 404);

export async function GET(request: Request, { params }: Context) {
  const context = await embedRequestContext(request, "view");
  if (context instanceof Response) return context;
  const id = idSchema.safeParse((await params).permissionSetId);
  if (!id.success) return notFound();
  // A set lists datasets and fields by name.
  if (!(await seesEveryDataset(context.projectId, context.userId)))
    return embedJson({ error: NEEDS_EVERY_DATASET }, 403);
  try {
    const permissionSet = await readEmbedPermissionSet(context.projectId, id.data);
    return permissionSet ? embedJson({ permissionSet }) : notFound();
  } catch {
    return embedJson({ error: "Could not load the permission set." }, 500);
  }
}

export async function PUT(request: Request, { params }: Context) {
  const context = await embedRequestContext(request, "manage");
  if (context instanceof Response) return context;
  const id = idSchema.safeParse((await params).permissionSetId);
  if (!id.success) return notFound();
  const body = await readEmbedJson(request);
  if (body instanceof Response) return body;
  const parsed = embedPermissionSetUpdateSchema.safeParse(body);
  if (!parsed.success) return embedJson({ error: "Enter a valid permission set." }, 400);
  try {
    const result = await updateEmbedPermissionSet(context.projectId, id.data, parsed.data);
    if (result === "stale") {
      return embedJson(
        { error: "Someone else changed this permission set. Reload it and apply your edit again." },
        409,
      );
    }
    return result ? embedJson({ permissionSet: result }) : notFound();
  } catch {
    return embedJson({ error: "Could not save the permission set." }, 500);
  }
}

export async function DELETE(request: Request, { params }: Context) {
  const context = await embedRequestContext(request, "manage");
  if (context instanceof Response) return context;
  const id = idSchema.safeParse((await params).permissionSetId);
  if (!id.success) return notFound();
  try {
    return (await deleteEmbedPermissionSet(context.projectId, id.data))
      ? embedJson({ deleted: true })
      : notFound();
  } catch {
    return embedJson({ error: "Could not delete the permission set." }, 500);
  }
}
