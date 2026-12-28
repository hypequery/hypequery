import { NextResponse } from "next/server";
import { z } from "zod";

import { auth } from "@/auth";
import { readJson } from "@/lib/http/bounded-body";
import { clientAddressHeader } from "@/lib/http/client-address";
import { resolveConnectorConsentContext } from "@/lib/connector/consent";
import { approveConnectorGrant, ensureConnectorOAuthResource } from "@/lib/connector/oauth";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const consentSchema = z
  .object({ oauthQuery: z.string().min(1).max(16_384), accept: z.boolean() })
  .strict();
const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

/** A member approves or denies a client on the hypequery connector. */
export async function POST(request: Request) {
  const parsed = consentSchema.safeParse(await readJson(request));
  const context = await resolveConnectorConsentContext(
    request,
    parsed.success ? parsed.data.oauthQuery : "",
  );
  if ("error" in context) return json({ error: context.error }, context.status);
  if (!parsed.success) return json({ error: "Invalid consent request." }, 400);

  try {
    await ensureConnectorOAuthResource(context.resource);
    const consent = await auth.handler(
      new Request(`${context.issuer}/api/auth/oauth2/consent`, {
        method: "POST",
        headers: {
          ...clientAddressHeader(request.headers),
          cookie: request.headers.get("cookie") ?? "",
          origin: context.issuer,
          "content-type": "application/json",
        },
        body: JSON.stringify({ accept: parsed.data.accept, oauth_query: parsed.data.oauthQuery }),
      }),
    );
    const result = (await consent.json()) as { url?: string; error?: string };
    if (!consent.ok || !result.url) {
      return json({ error: result.error ?? "The authorization request expired." }, consent.status);
    }
    if (parsed.data.accept) {
      await approveConnectorGrant({
        userId: context.userId,
        clientId: context.clientId,
        organizationId: context.organizationId,
        scopes: context.scopes,
      });
    }
    return json({ redirectTo: result.url });
  } catch {
    return json({ error: "Could not complete the connection." }, 500);
  }
}
