type Environment = Readonly<Record<string, string | undefined>>;

/** The gateway's process-local execution limits, applied to REST and MCP alike. */
export type GatewayExecutionLimits = {
  readonly maxConcurrentGlobal: number;
  readonly maxConcurrentPerIdentity: number;
  readonly maxRequestsPerWindow: number;
  readonly windowMs: number;
};

/** Deliberately tight, so a local loop cannot hammer a developer's ClickHouse. */
export const LOCAL_GATEWAY_EXECUTION_LIMITS: GatewayExecutionLimits = Object.freeze({
  maxConcurrentGlobal: 16,
  maxConcurrentPerIdentity: 2,
  maxRequestsPerWindow: 30,
  windowMs: 60_000,
});

/**
 * Interim values, until per-plan limits are set. The shared limiter
 * (`shared-limiter.ts`) takes over from this process-local one when configured.
 *
 * Sized for a dashboard on one credential: a page that fires a dozen tiles at
 * once is admitted, and 600 a minute covers several viewers refreshing it.
 * Per-identity concurrency matches the executor's per-project slots, so the
 * gateway does not admit work the executor would only queue.
 */
export const BETA_GATEWAY_EXECUTION_LIMITS: GatewayExecutionLimits = Object.freeze({
  maxConcurrentGlobal: 64,
  maxConcurrentPerIdentity: 8,
  maxRequestsPerWindow: 600,
  windowMs: 60_000,
});

const VARIABLES = {
  maxConcurrentGlobal: { name: "HYPEQUERY_GATEWAY_MAX_CONCURRENT", max: 10_000 },
  maxConcurrentPerIdentity: { name: "HYPEQUERY_GATEWAY_MAX_CONCURRENT_PER_IDENTITY", max: 1_000 },
  maxRequestsPerWindow: { name: "HYPEQUERY_GATEWAY_MAX_REQUESTS_PER_WINDOW", max: 1_000_000 },
  windowMs: { name: "HYPEQUERY_GATEWAY_RATE_WINDOW_MS", max: 3_600_000 },
} as const;

/**
 * Shared-limiter variables renamed when projects replaced environments.
 * A deployment still setting one would silently lose that limit, so
 * it is reported like an invalid value, naming the variable that replaced it.
 */
const RENAMED_VARIABLES = [
  [
    "HYPEQUERY_GATEWAY_ENVIRONMENT_REQUESTS_PER_MINUTE",
    "HYPEQUERY_GATEWAY_PROJECT_REQUESTS_PER_MINUTE",
  ],
  ["HYPEQUERY_GATEWAY_ENVIRONMENT_BURST", "HYPEQUERY_GATEWAY_PROJECT_BURST"],
] as const;

/**
 * Reads the limits from validated environment variables.
 *
 * Production defaults to the beta values and development to the local ones, so
 * an unset variable never ships the development ceiling to customers. Problems
 * are appended to `errors` so they are reported with the rest of the server
 * environment at startup.
 */
export function parseGatewayExecutionLimits(
  environment: Environment,
  errors: string[],
): GatewayExecutionLimits {
  const defaults =
    environment.NODE_ENV === "production"
      ? BETA_GATEWAY_EXECUTION_LIMITS
      : LOCAL_GATEWAY_EXECUTION_LIMITS;
  const limits = { ...defaults };

  for (const [legacy, replacement] of RENAMED_VARIABLES) {
    if (environment[legacy]?.trim()) {
      errors.push(`${legacy} was renamed: set ${replacement} instead.`);
    }
  }

  for (const key of Object.keys(VARIABLES) as (keyof GatewayExecutionLimits)[]) {
    const { name, max } = VARIABLES[key];
    const raw = environment[name]?.trim();
    if (!raw) continue;
    const parsed = Number(raw);
    if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > max) {
      errors.push(`${name} must be an integer from 1 through ${max}.`);
      continue;
    }
    limits[key] = parsed;
  }

  if (limits.maxConcurrentPerIdentity > limits.maxConcurrentGlobal) {
    errors.push(
      `${VARIABLES.maxConcurrentPerIdentity.name} must not exceed ${VARIABLES.maxConcurrentGlobal.name}.`,
    );
  }
  return Object.freeze(limits);
}

/** For callers outside server startup, where an invalid value must still stop the process. */
export function gatewayExecutionLimitsFromEnvironment(environment: Environment) {
  const errors: string[] = [];
  const limits = parseGatewayExecutionLimits(environment, errors);
  if (errors.length) {
    throw new Error(`Invalid gateway limits:\n${errors.map((error) => `- ${error}`).join("\n")}`);
  }
  return limits;
}
