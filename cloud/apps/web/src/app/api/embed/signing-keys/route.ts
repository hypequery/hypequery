import { embedJson, embedRequestContext, readEmbedJson } from "@/lib/embed-access/route-context";
import { signingKeyCreateInputSchema } from "@/lib/signing-keys/schemas";
import {
  MAX_ACTIVE_SIGNING_KEYS,
  createSigningKey,
  listSigningKeys,
} from "@/lib/signing-keys/store";
import { publicSigningJwk, signingKeyTokenShape } from "@/lib/signing-keys/verify";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function view(key: Awaited<ReturnType<typeof listSigningKeys>>[number]) {
  return { ...key, publicJwk: publicSigningJwk(key), active: key.revokedAt === null };
}

/** The project's managed signing keys: public keys only. */
export async function GET(request: Request) {
  const context = await embedRequestContext(request, "view");
  if (context instanceof Response) return context;
  try {
    const keys = await listSigningKeys(context.projectId);
    return embedJson({
      keys: keys.map(view),
      ...signingKeyTokenShape(context.target.project.protocolName),
    });
  } catch {
    return embedJson({ error: "Could not load the signing keys." }, 500);
  }
}

/** Creates a key pair; the private key is in this response only. */
export async function POST(request: Request) {
  // A signing key's tokens act with a credential's access, so creating one
  // needs the right to issue credentials too.
  const context = await embedRequestContext(request, "manage", "credentials:manage");
  if (context instanceof Response) return context;
  const body = await readEmbedJson(request);
  if (body instanceof Response) return body;
  const parsed = signingKeyCreateInputSchema.safeParse(body);
  if (!parsed.success) {
    return embedJson({ error: "Name the key, and list any roles and scopes it needs." }, 400);
  }
  try {
    const created = await createSigningKey({
      projectId: context.projectId,
      ...parsed.data,
      actorUserId: context.userId,
    });
    if (created === "limit") {
      return embedJson(
        {
          error: `A project can have ${MAX_ACTIVE_SIGNING_KEYS} active signing keys. Revoke one you no longer use first.`,
        },
        409,
      );
    }
    return embedJson({
      key: view(created.key),
      privateKey: JSON.stringify(created.privateJwk),
      ...signingKeyTokenShape(context.target.project.protocolName),
    });
  } catch {
    return embedJson({ error: "Could not create the signing key." }, 500);
  }
}
