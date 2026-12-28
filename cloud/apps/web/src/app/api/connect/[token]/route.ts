import { NextResponse } from "next/server";

import { auth } from "@/auth";
import { authorizeConnectionLink } from "@/lib/clickhouse/connection-link-access";
import { consumeConnectionLink, releaseConnectionLink } from "@/lib/clickhouse/connection-links";
import { clickHouseConnectionSchema } from "@hypequery/onboard-engine/connection-input";
import { readJson } from "@/lib/http/bounded-body";
import {
  readProjectConnection,
  saveProjectConnection,
} from "@/lib/project-connection/connection-service";
import { isSameOriginRequest } from "@/lib/http/same-origin";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Params = { params: Promise<{ token: string }> };
const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

/** The connection form behind a one-time link: its project, not the active one. */
async function access(request: Request, token: string) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session?.user)
    return { ok: false, response: json({ error: "Sign in to continue." }, 401) } as const;
  const result = await authorizeConnectionLink(token, session.user.id);
  if (result.status === "forbidden")
    return {
      ok: false,
      response: json({ error: "Ask an organisation owner or admin to connect ClickHouse." }, 403),
    } as const;
  if (result.status === "invalid")
    return {
      ok: false,
      response: json(
        { error: "This link has expired or was already used. Ask Claude for a new one." },
        410,
      ),
    } as const;
  return { ok: true, ...result, userId: session.user.id } as const;
}

export async function GET(request: Request, { params }: Params): Promise<Response> {
  const { token } = await params;
  const allowed = await access(request, token);
  if (!allowed.ok) return allowed.response;
  const connection = await readProjectConnection(allowed.link.organizationId, allowed.target);
  if (!connection) return json({ error: "No ClickHouse connection has been saved." }, 404);
  return json({ connection });
}

export async function POST(request: Request, { params }: Params): Promise<Response> {
  if (!isSameOriginRequest(request)) return json({ error: "Invalid request origin." }, 403);
  const { token } = await params;
  const allowed = await access(request, token);
  if (!allowed.ok) return allowed.response;
  const parsed = clickHouseConnectionSchema.safeParse(await readJson(request));
  if (!parsed.success)
    return json({ error: "Check the host, database, username, and password." }, 400);
  // Claim the link before saving, so two concurrent saves can't both use it.
  // A save that fails releases it: a wrong password can be corrected.
  const claimedAt = new Date();
  if (!(await consumeConnectionLink(token, allowed.userId, claimedAt))) {
    return json(
      { error: "This link has expired or was already used. Ask Claude for a new one." },
      410,
    );
  }
  let saved = false;
  try {
    const outcome = await saveProjectConnection(
      {
        organizationId: allowed.link.organizationId,
        userId: allowed.userId,
        target: allowed.target,
      },
      parsed.data,
    );
    switch (outcome.status) {
      case "saved":
        saved = true;
        return json({ connection: outcome.connection });
      case "invalid-databases":
        return json({ error: outcome.message }, 400);
      case "default-database-locked":
      case "upload-connection":
        return json({ error: outcome.message }, 409);
      case "connection-failed":
        return json({ error: outcome.message }, 502);
      default:
        return json({ error: "Could not save the ClickHouse connection." }, 500);
    }
  } catch (error) {
    console.error(error);
    return json({ error: "Could not save the ClickHouse connection." }, 500);
  } finally {
    if (!saved) {
      await releaseConnectionLink(token, allowed.userId, claimedAt).catch((error: unknown) => {
        console.error("Could not release the connection link.", error);
      });
    }
  }
}
