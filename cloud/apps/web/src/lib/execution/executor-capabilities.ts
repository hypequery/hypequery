import {
  CLOUD_EXECUTOR_CAPABILITIES_PATH,
  CLOUD_EXECUTOR_FEATURES,
  validateCloudExecutorCapabilities,
  type CloudExecutorFeature,
} from "@hypequery-app/execution-contract";
import { ExecutorNotConfiguredError, resolveExecutionPool } from "./executor-destination";

/**
 * Which optional query features the running executor supports.
 *
 * The web deploys on every push and the executor is promoted by hand, so
 * production can run an executor older than this build. A feature it lacks
 * is not offered (an MCP schema, a tile editor's fields), so a user never
 * picks something the data plane would refuse. During skew it is simply
 * absent; execution still refuses a stale request on its own.
 *
 * - A 200 with a valid record: those features.
 * - A 404: the executor predates the endpoint, so none of the optional ones.
 * - A timeout, another status, an invalid record or a network error: the last
 *   known answer, or this build's full set when there is none, so a blip never
 *   hides a feature.
 * - No executor configured (local development, fixtures): the full set.
 *
 * Answers are cached in-process for `ttlMs`, and concurrent callers share one
 * request.
 */
export interface ExecutorCapabilitiesDependencies {
  readonly environment?: Readonly<Record<string, string | undefined>>;
  readonly fetch?: typeof globalThis.fetch;
  readonly now?: () => number;
  readonly warn?: (message: string, details: Record<string, unknown>) => void;
  readonly ttlMs?: number;
  readonly timeoutMs?: number;
}

export const EXECUTOR_CAPABILITIES_TTL_MS = 60_000;
export const EXECUTOR_CAPABILITIES_TIMEOUT_MS = 2_000;

type Features = ReadonlySet<CloudExecutorFeature>;

const ALL_FEATURES: Features = new Set(CLOUD_EXECUTOR_FEATURES);
const NO_FEATURES: Features = new Set();

export interface ExecutorCapabilities {
  features(): Promise<Features>;
  supports(feature: CloudExecutorFeature): Promise<boolean>;
}

export function createExecutorCapabilities(
  dependencies: ExecutorCapabilitiesDependencies = {},
): ExecutorCapabilities {
  const now = dependencies.now ?? Date.now;
  const warn = dependencies.warn ?? ((message, details) => console.warn(message, details));
  const ttlMs = dependencies.ttlMs ?? EXECUTOR_CAPABILITIES_TTL_MS;
  const timeoutMs = dependencies.timeoutMs ?? EXECUTOR_CAPABILITIES_TIMEOUT_MS;

  let cached: { readonly features: Features; readonly expiresAt: number } | undefined;
  let lastKnown: Features | undefined;
  let inFlight: Promise<Features> | undefined;

  async function ask(pool: ReturnType<typeof resolveExecutionPool>): Promise<Features> {
    const doFetch = dependencies.fetch ?? globalThis.fetch;
    const endpoint = new URL(
      CLOUD_EXECUTOR_CAPABILITIES_PATH.replace(/^\//, ""),
      pool.url.href.replace(/\/?$/, "/"),
    );
    try {
      const response = await doFetch(endpoint, {
        method: "GET",
        headers: { authorization: `Bearer ${pool.token}` },
        signal: AbortSignal.timeout(timeoutMs),
        redirect: "error",
        cache: "no-store",
      });
      if (response.status === 404) {
        await response.body?.cancel();
        return (lastKnown = NO_FEATURES);
      }
      if (response.status !== 200) {
        await response.body?.cancel();
        warn("Executor capabilities unavailable.", {
          code: "HQ_CLOUD_EXECUTOR_CAPABILITIES_UNAVAILABLE",
          status: response.status,
        });
        return lastKnown ?? ALL_FEATURES;
      }
      const record = validateCloudExecutorCapabilities(await response.json());
      return (lastKnown = new Set(record.features));
    } catch (error) {
      warn("Executor capabilities unavailable.", {
        code: "HQ_CLOUD_EXECUTOR_CAPABILITIES_UNAVAILABLE",
        ...(error instanceof Error ? { name: error.name } : {}),
      });
      return lastKnown ?? ALL_FEATURES;
    }
  }

  async function refresh(): Promise<Features> {
    let pool: ReturnType<typeof resolveExecutionPool>;
    try {
      pool = resolveExecutionPool({ projectId: "capabilities" }, dependencies.environment);
    } catch (error) {
      if (error instanceof ExecutorNotConfiguredError) return ALL_FEATURES;
      throw error;
    }
    const features = await ask(pool);
    cached = { features, expiresAt: now() + ttlMs };
    const missing = CLOUD_EXECUTOR_FEATURES.filter((feature) => !features.has(feature));
    if (missing.length > 0) {
      warn("Executor lacks features this web build offers; hiding them.", {
        code: "HQ_CLOUD_EXECUTOR_FEATURES_MISSING",
        missing,
      });
    }
    return features;
  }

  async function features(): Promise<Features> {
    if (cached && now() < cached.expiresAt) return cached.features;
    return (inFlight ??= refresh().finally(() => {
      inFlight = undefined;
    }));
  }

  return {
    features,
    async supports(feature) {
      return (await features()).has(feature);
    },
  };
}

const shared = createExecutorCapabilities();

/** Whether the running executor runs `feature`; see `createExecutorCapabilities`. */
export function executorSupports(feature: CloudExecutorFeature): Promise<boolean> {
  return shared.supports(feature);
}
