import { NextResponse } from "next/server";
import { authorizeConnectionLink } from "@/lib/clickhouse/connection-link-access";
import { can } from "@/lib/organizations/capabilities";
import { getOrganizationRequestContext } from "@/lib/organizations/request-context";
import { isSameOriginRequest } from "@/lib/http/same-origin";
import { z } from "zod";

import { auth } from "@/auth";
import { checkConnectionCapabilities } from "@hypequery/onboard-engine/connection-capabilities";
import { connectionFixes } from "@/lib/clickhouse/connection-fixes";
import { readonlyAccessReport } from "@hypequery/onboard-engine/access-profile";
import {
  allowedDatabases,
  clickHouseConnectionSchema,
} from "@hypequery/onboard-engine/connection-input";
import {
  databaseSelectionError,
  listClickHouseDatabases,
} from "@hypequery/onboard-engine/databases";
import {
  ClickHouseConnectionError,
  hostNotAllowed,
  queryClickHouse,
  testClickHouseConnection,
} from "@/lib/clickhouse/test-connection";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** ClickHouse's code for a default database that doesn't exist on the server. */
const UNKNOWN_DATABASE = 81;

/**
 * The database is optional here: the form tests host and credentials first,
 * then offers the databases this returns. Once databases are chosen, each one's
 * SELECT grant is checked.
 */
const testSchema = clickHouseConnectionSchema.extend({
  database: z.string().trim().max(128).default(""),
});

/**
 * Who may make the app dial a ClickHouse host: a member who sees the selected
 * project's workspace (as v1 `connections.test`), or the member a one-time
 * connect link was made for, who may be working in another
 * organisation. Private addresses are refused either way.
 */
async function mayTestConnections(request: Request): Promise<true | NextResponse> {
  const link = request.headers.get("x-hypequery-connect-link");
  if (link) {
    const session = await auth.api.getSession({ headers: request.headers });
    if (!session?.user) {
      return NextResponse.json({ error: "Sign in to test a connection." }, { status: 401 });
    }
    const access = await authorizeConnectionLink(link, session.user.id);
    if (access.status === "invalid") {
      return NextResponse.json(
        { error: "This link has expired or was already used. Ask Claude for a new one." },
        { status: 410 },
      );
    }
    if (access.status === "forbidden") {
      return NextResponse.json(
        { error: "Ask an organisation owner or admin to connect ClickHouse." },
        { status: 403 },
      );
    }
    return true;
  }
  const context = await getOrganizationRequestContext(request);
  if (!context) {
    return NextResponse.json({ error: "Select an organisation to continue." }, { status: 401 });
  }
  if (!can(context.membership.role, "workspace:view")) {
    return NextResponse.json({ error: "Your role cannot test connections." }, { status: 403 });
  }
  return true;
}

export async function POST(request: Request) {
  // Cookie-authenticated and it dials a host the body names: only the app's own
  // pages may ask (security assessment 2026-12), as for the other connection routes.
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });
  }
  const allowed = await mayTestConnections(request);
  if (allowed !== true) return allowed;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid connection details." }, { status: 400 });
  }

  const parsed = testSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Check the host, database, username, and password." },
      { status: 400 },
    );
  }
  // Without a default there is no selection yet: the listed databases are ignored.
  const withoutDatabase = { ...parsed.data, databases: undefined, database: "" };
  let input = parsed.data.database ? parsed.data : withoutDatabase;
  const selectionError = input.database ? databaseSelectionError(allowedDatabases(input)) : null;
  if (selectionError) return NextResponse.json({ error: selectionError }, { status: 400 });

  try {
    let missingDatabase: string | undefined;
    const profile = await testClickHouseConnection(input).catch((error: unknown) => {
      if (
        !(error instanceof ClickHouseConnectionError) ||
        error.exceptionCode !== UNKNOWN_DATABASE ||
        !input.database
      )
        throw error;
      // The host and credentials may be right: list what is there to choose from.
      missingDatabase = input.database;
      input = withoutDatabase;
      return testClickHouseConnection(input);
    });
    const [capabilities, listing] = await Promise.all([
      checkConnectionCapabilities(input, queryClickHouse, profile, {
        includeQueryLog:
          typeof body === "object" &&
          body !== null &&
          "checkQueryLog" in body &&
          body.checkQueryLog === true,
      }),
      // A user who can't list databases can still name one; the form offers that.
      listClickHouseDatabases(input, queryClickHouse, profile).catch((error: unknown) =>
        error instanceof ClickHouseConnectionError ? error : Promise.reject(error),
      ),
    ]);
    return NextResponse.json({
      ok: true,
      ...(missingDatabase ? { missingDatabase } : {}),
      access: { ...readonlyAccessReport(profile, input.username), capabilities },
      ...(listing instanceof ClickHouseConnectionError
        ? { databases: [], currentDatabase: null, databasesError: listing.message }
        : {
            databases: listing.databases,
            currentDatabase: listing.currentDatabase,
            ...(listing.truncated ? { databasesTruncated: true } : {}),
          }),
    });
  } catch (error) {
    if (error instanceof ClickHouseConnectionError) {
      // A host this instance may not dial never reached ClickHouse: the message
      // says what to change, and advice about its grants would mislead.
      return NextResponse.json(
        {
          error: error.message,
          ...(hostNotAllowed(error) ? {} : { fixes: connectionFixes(parsed.data.host) }),
        },
        { status: 502 },
      );
    }

    return NextResponse.json(
      { error: "Could not test the ClickHouse connection." },
      { status: 500 },
    );
  }
}
