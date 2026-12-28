/**
 * The report a self-hosted hypequery app sends every 12 hours. The app's side
 * is cloud/apps/web/src/lib/self-hosted/telemetry.ts, and what operators are
 * told is cloud/docs/self-hosting/telemetry.md. `instances.test.ts` compares
 * these lists with the app's telemetry-contract.json.
 */
export const INSTANCE_REPORT_VALUES = {
  plan: ['oss', 'self-hosted:enterprise'],
  counts: ['0', '1', '2-5', '6-20', '21-100', '101-1000', '1001-10000', '10001-100000', '100001+'],
  totals: ['organizations', 'users', 'projects', 'connectedProjects', 'publishedProjects'],
  activity: ['gatewayRequests', 'tenantRequests', 'endUserRequests', 'mcpRequests', 'chatTurns', 'embedChatTurns', 'tenants'],
  assistant: ['none', 'anthropic-api', 'gateway'],
  signIn: ['password', 'google', 'github', 'gitlab', 'microsoft', 'oidc'],
  mail: ['none', 'smtp', 'resend'],
} as const;

type Counts = Record<string, string>;
export type InstanceReport = {
  schema: 1; instanceId: string; sentAt: string; version: string; plan: string; licenseId?: string; activated: boolean;
  totals: Counts; last12h: Counts; last7d: Counts;
  settings: { assistant: string; signIn: string[]; mail: string; privateClickHouse: boolean };
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const VERSION = /^(?:dev|\d{1,5}\.\d{1,5}\.\d{1,5}(?:-[0-9A-Za-z.-]{1,40})?)$/;
const LICENSE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

type Check = (value: unknown) => boolean;
const matches = (pattern: RegExp): Check => value => typeof value === 'string' && pattern.test(value);
const oneOf = (values: readonly string[]): Check => value => typeof value === 'string' && values.includes(value);
const boolean: Check = value => typeof value === 'boolean';

/** An object with exactly these keys, each passing its check. */
const shape = (fields: Record<string, Check>, optional: Record<string, Check> = {}): Check => value =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).every(key => Object.hasOwn(fields, key) || Object.hasOwn(optional, key))
  && Object.entries(fields).every(([key, check]) => Object.hasOwn(value, key) && check((value as Record<string, unknown>)[key]))
  && Object.entries(optional).every(([key, check]) => !Object.hasOwn(value, key) || check((value as Record<string, unknown>)[key]));

const counts = (names: readonly string[]) => shape(Object.fromEntries(names.map(name => [name, oneOf(INSTANCE_REPORT_VALUES.counts)])));

const report = shape({
  schema: value => value === 1,
  instanceId: matches(UUID),
  sentAt: matches(TIMESTAMP),
  version: matches(VERSION),
  plan: oneOf(INSTANCE_REPORT_VALUES.plan),
  activated: boolean,
  totals: counts(INSTANCE_REPORT_VALUES.totals),
  last12h: counts(INSTANCE_REPORT_VALUES.activity),
  last7d: counts(INSTANCE_REPORT_VALUES.activity),
  settings: shape({
    assistant: oneOf(INSTANCE_REPORT_VALUES.assistant),
    signIn: value => Array.isArray(value) && new Set(value).size === value.length && value.every(oneOf(INSTANCE_REPORT_VALUES.signIn)),
    mail: oneOf(INSTANCE_REPORT_VALUES.mail),
    privateClickHouse: boolean,
  }),
}, { licenseId: matches(LICENSE_ID) });

/** Unknown keys are refused at every level, so nothing undocumented is stored. */
export function isInstanceReport(input: unknown): input is InstanceReport {
  return report(input);
}
