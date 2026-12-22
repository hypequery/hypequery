import { embedJwtIssuerInputSchema } from "@/lib/embed-jwt/schemas";
import {
  EmbedJwtIssuerReferenceError,
  deleteEmbedJwtIssuer,
  readEmbedJwtIssuer,
  readEmbedJwtIssuerAccess,
  readEmbedJwtIssuerHealth,
} from "@/lib/embed-jwt/store";
import { saveJwtIssuer } from "@/lib/customer-access/jwt-issuer";
import { embedJson, embedRequestContext, readEmbedJson } from "@/lib/embed-access/route-context";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  const context = await embedRequestContext(request, "view");
  if (context instanceof Response) return context;
  try {
    const issuer = await readEmbedJwtIssuer(context.projectId);
    const [health, access] = issuer
      ? await Promise.all([
          readEmbedJwtIssuerHealth(context.projectId, issuer),
          readEmbedJwtIssuerAccess(context.projectId, issuer),
        ])
      : [null, null];
    return embedJson({ issuer, health, access });
  } catch {
    return embedJson({ error: "Could not load the identity provider settings." }, 500);
  }
}

/** Creates the issuer, or replaces it when `expectedRevision` is sent. */
export async function PUT(request: Request) {
  // An issuer lets an outside key set act with a server credential's access,
  // so configuring one needs the right to issue credentials too.
  const context = await embedRequestContext(request, "manage", "credentials:manage");
  if (context instanceof Response) return context;
  const body = await readEmbedJson(request);
  if (body instanceof Response) return body;
  const parsed = embedJwtIssuerInputSchema.safeParse(body);
  if (!parsed.success) {
    return embedJson({ error: "Enter a valid issuer, audience, JWKS URL and claim mapping." }, 400);
  }

  try {
    const saved = await saveJwtIssuer(context.projectId, parsed.data, context.userId);
    if (saved.status === "jwks-unreadable") {
      return embedJson(
        {
          error:
            "The JWKS URL didn't return a public key set. It must be a public https URL serving JSON with a `keys` array.",
        },
        400,
      );
    }
    if (saved.status === "exists") {
      return embedJson(
        {
          error:
            "An identity provider is already configured. Send its expectedRevision to replace it.",
        },
        409,
      );
    }
    if (saved.status === "stale") {
      return embedJson(
        { error: "Someone else changed these settings. Reload them and apply your edit again." },
        409,
      );
    }
    if (saved.status === "not-configured")
      return embedJson({ error: "No identity provider is configured." }, 404);
    return embedJson({ issuer: saved.issuer });
  } catch (error) {
    if (error instanceof EmbedJwtIssuerReferenceError) {
      return embedJson(
        {
          error:
            error.message === "credential"
              ? "Choose an active server API key from this project."
              : "Choose a permission set from this project.",
        },
        400,
      );
    }
    return embedJson({ error: "Could not save the identity provider settings." }, 500);
  }
}

export async function DELETE(request: Request) {
  const context = await embedRequestContext(request, "manage", "credentials:manage");
  if (context instanceof Response) return context;
  try {
    return (await deleteEmbedJwtIssuer(context.projectId, context.userId))
      ? embedJson({ deleted: true })
      : embedJson({ error: "No identity provider is configured." }, 404);
  } catch {
    return embedJson({ error: "Could not remove the identity provider settings." }, 500);
  }
}
