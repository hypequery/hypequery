import { readTelemetryBody } from './body';
import { telemetryConfig, type TelemetryConfig, type TelemetryEnvironment } from './config';
import type { RateLimiter } from './rate-limit';

export type Schedule = (callback: () => Promise<void>) => void;
export type Intake = { response: Response } | { config: TelemetryConfig; input: unknown };

/** An empty response that no cache may keep. */
export function telemetryStatus(status: number): Response {
  return new Response(null, { status, headers: { 'Cache-Control': 'no-store' } });
}

/** What every telemetry endpoint checks before looking at the report itself. */
export async function telemetryIntake(request: Request, env: TelemetryEnvironment, rateLimit: RateLimiter): Promise<Intake> {
  const config = telemetryConfig(env);
  if (!config) return { response: telemetryStatus(503) };
  // Checked before reading the body; senders drop a 429 without retrying.
  const limit = await rateLimit(request);
  if (limit === 'unconfigured') return { response: telemetryStatus(503) };
  if (limit === 'limited') return { response: telemetryStatus(429) };
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json'
    || (request.headers.get('content-encoding') ?? 'identity') !== 'identity') return { response: telemetryStatus(415) };
  try {
    return { config, input: await readTelemetryBody(request) };
  } catch (error) {
    return { response: telemetryStatus(error instanceof RangeError ? 413 : 400) };
  }
}
