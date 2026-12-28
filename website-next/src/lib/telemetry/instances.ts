import type { TelemetryEnvironment } from './config';
import { sendToPosthog } from './forward';
import { instanceBatch } from './instance-event';
import { isInstanceReport } from './instance-report';
import { telemetryIntake, telemetryStatus, type Schedule } from './intake';
import { platformRateLimit, type RateLimiter } from './rate-limit';

/** Takes one self-hosted instance's usage report and passes it to PostHog. */
export async function handleInstanceReport(
  request: Request, schedule: Schedule, env: TelemetryEnvironment = process.env, rateLimit: RateLimiter = platformRateLimit,
): Promise<Response> {
  const intake = await telemetryIntake(request, env, rateLimit);
  if ('response' in intake) return intake.response;
  const { config, input } = intake;
  if (!isInstanceReport(input)) return telemetryStatus(400);
  const batch = instanceBatch(input, config, new Date());
  schedule(() => sendToPosthog(batch, config, 'Instance'));
  return telemetryStatus(202);
}
