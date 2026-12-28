import { NextResponse } from "next/server";
import { z } from "zod";
import { searchEnabledEmbedTenants } from "@/lib/embed-access/store";
import { readJson } from "@/lib/http/bounded-body";
import { resolveConsentContext } from "@/lib/mcp-oauth/consent-context";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const searchSchema = z
  .object({
    oauthQuery: z.string().min(1).max(16_384),
    search: z.string().max(128).default(""),
  })
  .strict();
const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

/**
 * The customers an MCP consent may grant: enabled tenants in the
 * registry of the project the OAuth request targets. Gated exactly like
 * the approval itself, so it shows nobody anything they couldn't grant.
 */
export async function POST(request: Request) {
  const parsed = searchSchema.safeParse(await readJson(request));
  const context = await resolveConsentContext(
    request,
    parsed.success ? parsed.data.oauthQuery : "",
  );
  if ("error" in context) {
    const error =
      context.status === 400 && !parsed.success
        ? "Send the OAuth request and a search term."
        : context.error;
    return json({ error }, context.status);
  }
  if (!parsed.success) return json({ error: "Send the OAuth request and a search term." }, 400);
  try {
    return json({
      tenants: await searchEnabledEmbedTenants(context.projectId, parsed.data.search),
    });
  } catch {
    return json({ error: "Could not load customers." }, 500);
  }
}
