import type { TelemetryConfig } from './config';
import type { PosthogBatch } from './forward';
import type { InstanceReport } from './instance-report';

export const INSTANCE_EVENT = 'self_hosted_instance_reported';

const snakeCase = (name: string) => name.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`);
const named = (values: Record<string, string>, suffix = '') =>
  Object.fromEntries(Object.entries(values).map(([name, value]) => [`${snakeCase(name)}${suffix}`, value]));

/** How far an install has got, for one breakdown instead of three filters. */
export function instanceStage(report: InstanceReport): 'installed' | 'connected' | 'published' | 'activated' {
  if (report.activated) return 'activated';
  if (report.totals.publishedProjects !== '0') return 'published';
  if (report.totals.connectedProjects !== '0') return 'connected';
  return 'installed';
}

/**
 * One flat event per report. Dated when it arrived: an instance's own clock can
 * be wrong, and PostHog would file the event under the wrong day.
 */
export function instanceBatch(report: InstanceReport, config: TelemetryConfig, receivedAt: Date): PosthogBatch {
  return {
    token: config.token,
    batch: [{
      event: INSTANCE_EVENT,
      timestamp: receivedAt.toISOString(),
      properties: {
        distinct_id: report.instanceId,
        schema_version: report.schema,
        app_version: report.version,
        plan: report.plan,
        ...(report.licenseId ? { license_id: report.licenseId } : {}),
        stage: instanceStage(report),
        activated: report.activated,
        ...named(report.totals),
        ...named(report.last12h, '_12h'),
        ...named(report.last7d, '_7d'),
        assistant: report.settings.assistant,
        sign_in: report.settings.signIn,
        mail: report.settings.mail,
        private_clickhouse: report.settings.privateClickHouse,
        $geoip_disable: true,
        $process_person_profile: false,
      },
    }],
  };
}
