import { parseCspReports } from "@/lib/http/csp-report";
import { createViolationLog } from "@/lib/http/csp-violation-log";
import { readBoundedBody } from "@/lib/http/bounded-body";

export const dynamic = "force-dynamic";

/** Larger than any real report batch; anything bigger is dropped unread. */
const MAX_REPORT_BYTES = 32 * 1024;

const log = createViolationLog((violation) => console.warn("csp violation", violation));

/**
 * Collects CSP violation reports as structured logs, each kind at
 * most once a minute per instance. Unauthenticated, as browsers send them;
 * it answers 204 whatever arrives and stores nothing.
 */
export async function POST(request: Request) {
  try {
    for (const violation of parseCspReports(await readBoundedBody(request, MAX_REPORT_BYTES))) {
      log(violation);
    }
  } catch {
    // Too large or not UTF-8: nothing worth logging.
  }
  return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
}
