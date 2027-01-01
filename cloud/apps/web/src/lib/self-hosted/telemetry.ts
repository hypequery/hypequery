/**
 * Instance telemetry (decision 0034 §11): every 12 hours a self-hosted
 * instance tells us it exists and roughly how much it is used. The payload is
 * an instance id we can't tie to anyone, settings as enums and counts as
 * buckets: no hostname, name, email, slug or query text. `telemetry.test.ts`
 * pins it, and docs/self-hosting/telemetry.md lists it for operators. The
 * receiver is website-next/src/lib/telemetry/instances.ts, which refuses a
 * field or value it doesn't know: telemetry-contract.json keeps the two equal.
 *
 * `TELEMETRY_ENABLED=false` turns it off. With a licence key set it is always
 * sent, with the licence's id: that is how licence use is seen, and it is
 * Langfuse's rule too.
 */

import { isHostedCloud } from "@/lib/entitlements/instance";
import { instancePlan } from "@/lib/entitlements/instance-plan";
import { licenseKey, licenseStatus } from "@/lib/entitlements/license";
import type { SelfHostedPlan } from "@/lib/entitlements/plans";

type Environment = Readonly<Record<string, string | undefined>>;

export const TELEMETRY_ENABLED = "TELEMETRY_ENABLED";
export const TELEMETRY_URL = "HYPEQUERY_TELEMETRY_URL";
export const DEFAULT_TELEMETRY_URL = "https://hypequery.com/api/telemetry/instances";
export const TELEMETRY_INTERVAL_MS = 12 * 60 * 60 * 1_000;
export const TELEMETRY_SCHEMA = 1;
export const TELEMETRY_TIMEOUT_MS = 10_000;

function value(environment: Environment, name: string) {
  return environment[name]?.trim() || undefined;
}

export function telemetrySettingProblems(environment: Environment): string[] {
  const problems: string[] = [];
  const enabled = value(environment, TELEMETRY_ENABLED);
  if (enabled && enabled !== "true" && enabled !== "false") {
    problems.push(`${TELEMETRY_ENABLED} must be "true" or "false".`);
  }
  const url = value(environment, TELEMETRY_URL);
  if (url) {
    let protocol: string | undefined;
    try {
      protocol = new URL(url).protocol;
    } catch {
      // Reported below.
    }
    if (protocol !== "https:" && protocol !== "http:") {
      problems.push(`${TELEMETRY_URL} must be an http or https URL.`);
    }
  }
  return problems;
}

export type TelemetrySettings =
  | { readonly enabled: false; readonly reason: "hosted" | "not-production" | "opted-out" }
  | {
      readonly enabled: true;
      readonly url: string;
      readonly plan: SelfHostedPlan;
      /** A licence key is set, in date or not. Only a licence that says so lets it be turned off. */
      readonly licensed: boolean;
      /** Set when the operator asked for it off but has a licence key. */
      readonly optOutIgnored: boolean;
    };

export function telemetrySettings(environment: Environment): TelemetrySettings {
  const plan = instancePlan(environment);
  if (isHostedCloud(environment) || plan === null) return { enabled: false, reason: "hosted" };
  if (environment.NODE_ENV !== "production") return { enabled: false, reason: "not-production" };
  const optedOut = value(environment, TELEMETRY_ENABLED) === "false";
  const licensed = licenseKey(environment) !== undefined;
  const license = licenseStatus(environment);
  const mayOptOut =
    !licensed || ("license" in license && license.license.telemetryOptional === true);
  if (optedOut && mayOptOut) return { enabled: false, reason: "opted-out" };
  return {
    enabled: true,
    url: value(environment, TELEMETRY_URL) ?? DEFAULT_TELEMETRY_URL,
    plan,
    licensed,
    optOutIgnored: optedOut,
  };
}

/** What start-up prints, so nobody finds out from a packet capture. */
export function telemetryNotice(settings: TelemetrySettings): string {
  if (!settings.enabled) {
    return settings.reason === "opted-out"
      ? `Instance telemetry is off (${TELEMETRY_ENABLED}=false).`
      : "Instance telemetry is off.";
  }
  const origin = new URL(settings.url).origin;
  const fields = "The fields are listed in docs/self-hosting/telemetry.md.";
  if (settings.licensed) {
    const ignored = settings.optOutIgnored ? ` ${TELEMETRY_ENABLED}=false is ignored.` : "";
    return `Instance telemetry is on: an instance with a licence key sends bucketed usage counts and its licence id to ${origin} every 12 hours.${ignored} ${fields}`;
  }
  return `Instance telemetry is on: bucketed usage counts, with no names, hosts or query text, go to ${origin} every 12 hours. ${TELEMETRY_ENABLED}=false turns it off. ${fields}`;
}

export const COUNT_BUCKETS = [
  "0",
  "1",
  "2-5",
  "6-20",
  "21-100",
  "101-1000",
  "1001-10000",
  "10001-100000",
  "100001+",
] as const;
export type CountBucket = (typeof COUNT_BUCKETS)[number];

/** A count as a range: enough to see scale, too coarse to identify anyone. */
export function countBucket(count: number): CountBucket {
  if (!(count >= 1)) return "0";
  if (count === 1) return "1";
  if (count <= 5) return "2-5";
  if (count <= 20) return "6-20";
  if (count <= 100) return "21-100";
  if (count <= 1_000) return "101-1000";
  if (count <= 10_000) return "1001-10000";
  if (count <= 100_000) return "10001-100000";
  return "100001+";
}

export const ACTIVITY_FIELDS = [
  /** Data requests through the customer gateway: REST, SDK and MCP. */
  "gatewayRequests",
  /** Those made for one of the operator's customers (a tenant). */
  "tenantRequests",
  /** Those made by a signed-in end user: an embed or a tenant connector. */
  "endUserRequests",
  "mcpRequests",
  /** Assistant turns, in the app and in embeds. */
  "chatTurns",
  "embedChatTurns",
  /** Distinct tenants served. */
  "tenants",
] as const;
export type ActivityField = (typeof ACTIVITY_FIELDS)[number];
export type Activity = Readonly<Record<ActivityField, number>>;

export const TOTAL_FIELDS = [
  "organizations",
  "users",
  "projects",
  /** Projects with a ClickHouse connection. */
  "connectedProjects",
  /** Projects with a published model. */
  "publishedProjects",
] as const;
export type TotalField = (typeof TOTAL_FIELDS)[number];

export interface InstanceCounts {
  readonly totals: Readonly<Record<TotalField, number>>;
  readonly last12h: Activity;
  readonly last7d: Activity;
}

export const ASSISTANT_CLIENTS = ["none", "anthropic-api", "gateway"] as const;
export type AssistantClient = (typeof ASSISTANT_CLIENTS)[number];
export const MAIL_SETTINGS = ["none", "smtp", "resend"] as const;

/** What the instance is configured with, as switches and enums. */
export interface InstanceSettings {
  readonly assistant: AssistantClient;
  /** `password`, and each configured provider's id. */
  readonly signIn: readonly string[];
  readonly mail: (typeof MAIL_SETTINGS)[number];
  /** Whether a private ClickHouse host or range is allowed (0034 §7). */
  readonly privateClickHouse: boolean;
}

export interface TelemetryPayload {
  readonly schema: typeof TELEMETRY_SCHEMA;
  readonly instanceId: string;
  readonly sentAt: string;
  readonly version: string;
  readonly plan: SelfHostedPlan;
  /** The licence's id, never the key. Only from an instance with a licence, in date or not. */
  readonly licenseId?: string;
  /** A tenant or an end user was served in the last seven days. */
  readonly activated: boolean;
  readonly totals: Readonly<Record<TotalField, CountBucket>>;
  readonly last12h: Readonly<Record<ActivityField, CountBucket>>;
  readonly last7d: Readonly<Record<ActivityField, CountBucket>>;
  readonly settings: InstanceSettings;
}

function buckets<Field extends string>(
  fields: readonly Field[],
  counts: Readonly<Record<Field, number>>,
): Record<Field, CountBucket> {
  return Object.fromEntries(fields.map((field) => [field, countBucket(counts[field])])) as Record<
    Field,
    CountBucket
  >;
}

export function instanceVersion(environment: Environment): string {
  return value(environment, "HYPEQUERY_VERSION") ?? "dev";
}

export function telemetryPayload(input: {
  readonly instanceId: string;
  readonly now: Date;
  readonly environment: Environment;
  readonly plan: SelfHostedPlan;
  readonly counts: InstanceCounts;
  readonly settings: InstanceSettings;
}): TelemetryPayload {
  const license = licenseStatus(input.environment, input.now);
  return {
    schema: TELEMETRY_SCHEMA,
    instanceId: input.instanceId,
    sentAt: input.now.toISOString(),
    version: instanceVersion(input.environment),
    plan: input.plan,
    ...("license" in license ? { licenseId: license.license.id } : {}),
    activated: input.counts.last7d.tenantRequests > 0 || input.counts.last7d.endUserRequests > 0,
    totals: buckets(TOTAL_FIELDS, input.counts.totals),
    last12h: buckets(ACTIVITY_FIELDS, input.counts.last12h),
    last7d: buckets(ACTIVITY_FIELDS, input.counts.last7d),
    settings: input.settings,
  };
}

export interface TelemetryStore {
  /** A random id made on first use and kept in the database. */
  instanceId(): Promise<string>;
  counts(now: Date): Promise<InstanceCounts>;
}

export interface TelemetryDependencies {
  readonly store: TelemetryStore;
  readonly settings: (environment: Environment) => InstanceSettings;
  readonly fetch: typeof fetch;
  readonly now?: () => Date;
}

/**
 * Sends one report. An instance with no route out is normal, so a report
 * that can't be delivered is dropped quietly and the next one is tried on
 * schedule.
 */
export async function sendTelemetry(
  environment: Environment,
  dependencies: TelemetryDependencies,
): Promise<{ sent: boolean }> {
  const settings = telemetrySettings(environment);
  if (!settings.enabled) return { sent: false };
  const now = dependencies.now?.() ?? new Date();
  const payload = telemetryPayload({
    instanceId: await dependencies.store.instanceId(),
    now,
    environment,
    plan: settings.plan,
    counts: await dependencies.store.counts(now),
    settings: dependencies.settings(environment),
  });
  try {
    const response = await dependencies.fetch(settings.url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      redirect: "error",
      signal: AbortSignal.timeout(TELEMETRY_TIMEOUT_MS),
    });
    return { sent: response.ok };
  } catch {
    return { sent: false };
  }
}
