import { z } from "zod";
import { embedJson, embedRequestContext } from "@/lib/embed-access/route-context";
import { revokeSigningKey } from "@/lib/signing-keys/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Context = { params: Promise<{ keyId: string }> };
const idSchema = z.string().uuid();
const notFound = () => embedJson({ error: "No active signing key with that id." }, 404);

/** Revokes a key: its tokens are refused from the next request (decision 0019 §15). */
export async function DELETE(request: Request, { params }: Context) {
  const context = await embedRequestContext(request, "manage", "credentials:manage");
  if (context instanceof Response) return context;
  const id = idSchema.safeParse((await params).keyId);
  if (!id.success) return notFound();
  try {
    return (await revokeSigningKey(context.projectId, id.data, context.userId))
      ? embedJson({ revoked: true })
      : notFound();
  } catch {
    return embedJson({ error: "Could not revoke the signing key." }, 500);
  }
}
