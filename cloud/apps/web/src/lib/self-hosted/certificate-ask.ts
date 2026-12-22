/**
 * Whether the bundled proxy may get a certificate for a hostname (decision
 * 0034 §8). Caddy asks before each on-demand certificate, so only a project
 * that exists gets one: a stranger pointing names at the instance can't spend
 * its certificate authority's rate limit.
 */

import { customerDomain, endpointSlugFromHost } from "@/lib/endpoints/customer-host";
import { isHostedCloud } from "@/lib/entitlements/instance";

type Environment = Readonly<Record<string, string | undefined>>;

export async function mayIssueCertificate(
  hostname: string | null,
  options: {
    readonly environment?: Environment;
    readonly projectExists: (endpointSlug: string) => Promise<boolean>;
  },
): Promise<boolean> {
  const environment = options.environment ?? process.env;
  // Our hosted deployment's certificates are its load balancer's.
  if (isHostedCloud(environment) || !hostname) return false;
  // The proxy names the host without a port; the customer domain may carry one.
  const { port } = customerDomain(environment);
  const slug = endpointSlugFromHost(port ? `${hostname}:${port}` : hostname, environment);
  return slug !== null && (await options.projectExists(slug));
}
