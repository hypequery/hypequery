import { createHash, timingSafeEqual } from "node:crypto";

/**
 * Scheduled jobs (decision 0019 §9). Vercel cron
 * calls each `crons` path in `apps/web/vercel.json`, and on Google Cloud a
 * Cloud Scheduler job calls the same path (decision 0027), with GET
 * and `Authorization: Bearer $CRON_SECRET`. Without a configured secret no
 * request is a cron request, so a job is never open to the internet.
 */
export function isCronRequest(
  request: Request,
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  const secret = env.CRON_SECRET?.trim();
  if (!secret || secret.length < 16) return false;
  const presented = request.headers.get("authorization") ?? "";
  // Compared as digests, so neither the length nor the content leaks through timing.
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(presented), digest(`Bearer ${secret}`));
}

/** The answer to a request that isn't the scheduler's. */
export function cronRefusal(): Response {
  return Response.json(
    { error: { code: "UNAUTHENTICATED", message: "Cron jobs run only for the scheduler." } },
    { status: 401, headers: { "Cache-Control": "no-store" } },
  );
}

/** Runs one job for an authenticated cron request; failures are logged, never returned. */
export async function runCronJob(
  request: Request,
  name: string,
  job: () => Promise<Record<string, unknown>>,
  env?: Readonly<Record<string, string | undefined>>,
): Promise<Response> {
  if (!isCronRequest(request, env)) return cronRefusal();
  try {
    const result = await job();
    console.info("Cron job finished.", { job: name, ...result });
    return Response.json({ ok: true, ...result }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Cron job failed.", {
      job: name,
      ...(error instanceof Error ? { name: error.name, message: error.message } : {}),
    });
    return Response.json(
      { ok: false, error: { code: "INTERNAL", message: "The job failed; see the logs." } },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
