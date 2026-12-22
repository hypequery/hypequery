import { sql } from "drizzle-orm";
import { NextResponse } from "next/server";

import { checkReadiness } from "@/lib/health/readiness";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  const result = await checkReadiness({
    checkDatabase: async () => {
      // Import only after configuration passes so an absent DATABASE_URL can
      // produce a clean readiness response instead of a module-load failure.
      const { db } = await import("@/db");
      await db.execute(sql`select 1`);
    },
  });

  return NextResponse.json(
    {
      status: result.ready ? "ready" : "not-ready",
      checks: result.checks,
    },
    {
      status: result.ready ? 200 : 503,
      headers: { "Cache-Control": "no-store" },
    },
  );
}
