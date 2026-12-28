import type { TelemetryEnvironment } from './config';
import { forwardTelemetry } from './forward';
import { telemetryIntake, telemetryStatus, type Schedule } from './intake';
import { platformRateLimit, type RateLimiter } from './rate-limit';
import { isPythonEvent, validateBatch } from './validation';

export async function handleTelemetry(
  request: Request, schedule: Schedule, env: TelemetryEnvironment = process.env, rateLimit: RateLimiter = platformRateLimit,
): Promise<Response> {
  const intake = await telemetryIntake(request, env, rateLimit);
  if ('response' in intake) return intake.response;
  const { config, input } = intake;
  if (!validateBatch(input)) return telemetryStatus(400);
  // A 410 permanently disables this CLI version on the installation. Do not use
  // it for configuration errors, PostHog outages or malformed requests.
  if (input.batch.some(event => (isPythonEvent(event.event) ? config.disabledPythonVersions : config.disabledVersions)
    .has(event.properties.cli_version as string))) {
    return telemetryStatus(410);
  }
  schedule(() => forwardTelemetry(input.batch, config));
  return telemetryStatus(202);
}
