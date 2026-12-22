import { isHostedCloud } from "@/lib/entitlements/instance";

/**
 * Where an invocation is sent, and the credential it is sent with.
 *
 * The token is carried beside the URL rather than read at the call site so a
 * future regional or dedicated pool can rotate independently of the default
 * one. Decision 0008 names an execution pool in the routing contract for
 * exactly that reason, before there is more than one.
 */
export interface ExecutionPool {
  readonly name: string;
  readonly url: URL;
  readonly token: string;
}

export const EXECUTOR_URL_ENV = "HYPEQUERY_EXECUTOR_URL";
export const EXECUTOR_TOKEN_ENV = "HYPEQUERY_EXECUTOR_TOKEN";

export class ExecutorNotConfiguredError extends Error {
  readonly code = "HQ_CLOUD_EXECUTOR_NOT_CONFIGURED";

  constructor(message: string) {
    super(message);
    this.name = "ExecutorNotConfiguredError";
  }
}

function parsePoolUrl(raw: string, requireHttps: boolean): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ExecutorNotConfiguredError(`${EXECUTOR_URL_ENV} must be a valid URL.`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new ExecutorNotConfiguredError(`${EXECUTOR_URL_ENV} must use http or https.`);
  }
  // Plain HTTP is for running the two processes on one development machine,
  // and for a self-hosted instance, whose operator owns the network between
  // them (one compose network, by default). On our hosted deployment the hop
  // carries a principal and a resolved tenant, and decision 0008 requires a
  // private, authenticated path.
  if (requireHttps && url.protocol !== "https:") {
    throw new ExecutorNotConfiguredError(`${EXECUTOR_URL_ENV} must use https in production.`);
  }
  if (url.search || url.hash) {
    throw new ExecutorNotConfiguredError(`${EXECUTOR_URL_ENV} must not carry a query or fragment.`);
  }
  return url;
}

/**
 * Resolves the execution pool for a project.
 *
 * **The target is deliberately unused.** Taking it now fixes the signature
 * before regional and dedicated pools exist, so adding them later is a change
 * to this function rather than to every caller — and it documents that routing
 * is a property of the project, resolved server-side, never of the request.
 *
 * Nothing here reads a header, a query parameter, or a body. Decision 0008 is
 * explicit that the gateway "does not accept an execution-service URL from a
 * public request", and the way to guarantee that is for the resolver to have no
 * parameter that could carry one.
 */
export function resolveExecutionPool(
  target: { readonly projectId: string },
  environment: Readonly<Record<string, string | undefined>> = process.env,
): ExecutionPool {
  void target;
  const production = environment.NODE_ENV === "production";
  const raw = environment[EXECUTOR_URL_ENV]?.trim();
  const token = environment[EXECUTOR_TOKEN_ENV]?.trim();

  if (!raw) {
    throw new ExecutorNotConfiguredError(`${EXECUTOR_URL_ENV} is not configured.`);
  }
  if (!token) {
    throw new ExecutorNotConfiguredError(`${EXECUTOR_TOKEN_ENV} is not configured.`);
  }
  // Matches the executor's own startup check. A token short enough to be a
  // placeholder is almost always a placeholder that was never replaced, and
  // both ends refusing it is cheaper than one end discovering it.
  if (token.length < 32) {
    throw new ExecutorNotConfiguredError(`${EXECUTOR_TOKEN_ENV} is too short to be a real token.`);
  }

  return Object.freeze({
    name: "default",
    url: parsePoolUrl(raw, production && isHostedCloud(environment)),
    token,
  });
}

/** Whether an execution pool is configured, without throwing. Used by `meta`. */
export function isExecutionPoolConfigured(
  environment: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  try {
    resolveExecutionPool({ projectId: "probe" }, environment);
    return true;
  } catch {
    return false;
  }
}
