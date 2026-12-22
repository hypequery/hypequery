import { embedJson, embedRequestContext, readEmbedJson } from "@/lib/embed-access/route-context";
import { oidcAddresses as addresses, saveOidcClient } from "@/lib/customer-access/oidc-client";
import { embedOidcClientInputSchema } from "@/lib/tenant-mcp/oidc-client-schemas";
import {
  EmbedOidcPrerequisiteError,
  deleteEmbedOidcClient,
  readEmbedOidcClient,
} from "@/lib/tenant-mcp/oidc-client-store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** OIDC sign-in for tenants' MCP users. The client secret is never returned. */
export async function GET(request: Request) {
  const context = await embedRequestContext(request, "view");
  if (context instanceof Response) return context;
  try {
    const [client, urls] = await Promise.all([
      readEmbedOidcClient(context.projectId),
      addresses(context.projectId),
    ]);
    return embedJson({ client, ...urls });
  } catch {
    return embedJson({ error: "Could not load the sign-in settings." }, 500);
  }
}

/** Creates OIDC sign-in, or replaces it when `expectedRevision` is sent. */
export async function PUT(request: Request) {
  // Sign-in issues MCP access under the JWT issuer's credential, so it needs
  // the right to issue credentials, as configuring that issuer does.
  const context = await embedRequestContext(request, "manage", "credentials:manage");
  if (context instanceof Response) return context;
  const body = await readEmbedJson(request);
  if (body instanceof Response) return body;
  const parsed = embedOidcClientInputSchema.safeParse(body);
  if (!parsed.success) {
    return embedJson(
      { error: "Enter an https issuer, a client ID and, the first time, a client secret." },
      400,
    );
  }

  try {
    const saved = await saveOidcClient(context.projectId, parsed.data, context.userId);
    if (saved.status === "discovery-unreadable") {
      return embedJson(
        {
          error:
            "The issuer's /.well-known/openid-configuration couldn't be read. It must be a public https URL serving JSON.",
        },
        400,
      );
    }
    if (saved.status === "discovery-invalid") return embedJson({ error: saved.message }, 400);
    if (saved.status === "exists") {
      return embedJson(
        { error: "Sign-in is already configured. Send its expectedRevision to replace it." },
        409,
      );
    }
    if (saved.status === "stale") {
      return embedJson(
        { error: "Someone else changed these settings. Reload them and apply your edit again." },
        409,
      );
    }
    if (saved.status === "secret-required") {
      return embedJson({ error: "Enter the client secret." }, 400);
    }
    if (saved.status === "not-configured")
      return embedJson({ error: "Sign-in isn't configured." }, 404);
    return embedJson({ client: saved.client, ...(await addresses(context.projectId)) });
  } catch (error) {
    if (error instanceof EmbedOidcPrerequisiteError) {
      return embedJson(
        {
          error:
            "Set up your identity provider's JWTs first: sign-in reads the customer and access level with the same claims.",
        },
        409,
      );
    }
    return embedJson({ error: "Could not save the sign-in settings." }, 500);
  }
}

/** Removes sign-in; every tenant MCP connection ends with it. */
export async function DELETE(request: Request) {
  const context = await embedRequestContext(request, "manage", "credentials:manage");
  if (context instanceof Response) return context;
  try {
    return (await deleteEmbedOidcClient(context.projectId, context.userId))
      ? embedJson({ deleted: true })
      : embedJson({ error: "Sign-in isn't configured." }, 404);
  } catch {
    return embedJson({ error: "Could not remove the sign-in settings." }, 500);
  }
}
