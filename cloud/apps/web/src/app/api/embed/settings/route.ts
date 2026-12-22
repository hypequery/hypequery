import { z } from "zod";
import { embedJson, embedRequestContext, readEmbedJson } from "@/lib/embed-access/route-context";
import { setAllowedOrigins } from "@/lib/customer-access/allowed-origins";
import { MAX_ALLOWED_ORIGINS } from "@/lib/embed-settings/origins";
import { readEmbedSettings } from "@/lib/embed-settings/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const bodySchema = z
  .object({
    allowedOrigins: z.array(z.string().max(300)).max(MAX_ALLOWED_ORIGINS),
    expectedRevision: z.number().int().min(0),
    /** `listed` accepts only registered customers; `automatic` registers on first use. */
    tenantRegistration: z.enum(["automatic", "listed"]).optional(),
  })
  .strict();

export async function GET(request: Request) {
  const context = await embedRequestContext(request, "view");
  if (context instanceof Response) return context;
  try {
    return embedJson({ settings: await readEmbedSettings(context.projectId) });
  } catch {
    return embedJson({ error: "Could not load the embed settings." }, 500);
  }
}

/** Replaces the allowed origins; `expectedRevision` is the revision read (0 before any save). */
export async function PUT(request: Request) {
  // Origins widen where end-user tokens work, so this needs the right to
  // issue credentials too, like the identity provider settings.
  const context = await embedRequestContext(request, "manage", "credentials:manage");
  if (context instanceof Response) return context;
  const body = await readEmbedJson(request);
  if (body instanceof Response) return body;
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return embedJson(
      {
        error: `Send allowedOrigins (at most ${MAX_ALLOWED_ORIGINS}) and the expectedRevision you read.`,
      },
      400,
    );
  }
  try {
    const saved = await setAllowedOrigins({
      projectId: context.projectId,
      ...parsed.data,
    });
    if (saved.status === "invalid") {
      return embedJson(
        {
          error:
            "Each allowed origin is a scheme and host, like https://app.example.com or https://*.example.com. Use https, except for localhost; give Unicode hosts in their xn-- form; a wildcard can't cover a public suffix such as *.co.uk or *.vercel.app, or an IP.",
          invalid: saved.invalid,
        },
        400,
      );
    }
    if (saved.status === "stale") {
      return embedJson(
        { error: "Someone else changed these settings. Reload them and apply your edit again." },
        409,
      );
    }
    return embedJson({ settings: saved.settings });
  } catch {
    return embedJson({ error: "Could not save the embed settings." }, 500);
  }
}
