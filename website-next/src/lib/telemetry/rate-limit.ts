import { checkRateLimit } from '@vercel/firewall';
import { getCloudflareContext } from '@opennextjs/cloudflare';

/** Must match the rate-limit ID of the Vercel Firewall rule that guards this endpoint. */
export const TELEMETRY_RATE_LIMIT_ID = 'cli-telemetry';

export type RateLimitResult = 'allowed' | 'limited' | 'unconfigured';
export type RateLimiter = (request: Request) => Promise<RateLimitResult>;

/** A missing rule fails closed; transient firewall errors fail open so outages do not drop telemetry. */
export async function firewallRateLimit(request: Request): Promise<RateLimitResult> {
  try {
    const { rateLimited, error } = await checkRateLimit(TELEMETRY_RATE_LIMIT_ID, { request, timeout: 1000 });
    if (error === 'not-found') return 'unconfigured';
    return rateLimited ? 'limited' : 'allowed';
  } catch {
    console.error('CLI telemetry rate limit check failed');
    return 'allowed';
  }
}

type CloudflareRateLimit = { limit(options: { key: string }): Promise<{ success: boolean }> };

/** The Worker's bindings, or undefined when this is not running on Cloudflare. */
function cloudflareEnv(): Record<string, unknown> | undefined {
  try {
    return getCloudflareContext().env as unknown as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

/**
 * On Cloudflare the limit is the `TELEMETRY_RATE_LIMITER` binding in
 * wrangler.jsonc (same numbers as the Vercel Firewall rule), counted per client
 * IP. Same failure policy as above: a missing binding fails closed, an error
 * while counting fails open.
 */
async function cloudflareRateLimit(request: Request, env: Record<string, unknown>): Promise<RateLimitResult> {
  const limiter = env.TELEMETRY_RATE_LIMITER as CloudflareRateLimit | undefined;
  if (!limiter) return 'unconfigured';
  try {
    const { success } = await limiter.limit({ key: request.headers.get('cf-connecting-ip') ?? 'unknown' });
    return success ? 'allowed' : 'limited';
  } catch {
    console.error('CLI telemetry rate limit check failed');
    return 'allowed';
  }
}

/** The platform's rate limiter: the Cloudflare binding on a Worker, the Vercel Firewall otherwise. */
export async function platformRateLimit(request: Request): Promise<RateLimitResult> {
  const env = cloudflareEnv();
  return env ? cloudflareRateLimit(request, env) : firewallRateLimit(request);
}
