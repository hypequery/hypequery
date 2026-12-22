/**
 * The customer origin (decision 0007): every project is served from its own
 * host, `{slug}.{customer domain}`, apart from the app's, so an app session
 * cookie never reaches a customer's page and one project's embed frame is a
 * different origin from another's.
 *
 * Our hosted deployment's domain is `hypequery.app`. A self-hosted instance
 * names its own with `HYPEQUERY_CUSTOMER_DOMAIN` (decision 0034 §8): one
 * wildcard DNS record, `*.{domain}`, pointing at the instance. A port is
 * allowed (`customers.example.com:8443`), and a `localhost` domain is served
 * over http for local runs (`localhost:3000` gives `http://{slug}.localhost:3000`).
 *
 * Reads `process.env` directly so middleware can use it. The value is
 * validated at boot (`customerDomainProblems`).
 */

type Environment = Readonly<Record<string, string | undefined>>;

export const CUSTOMER_DOMAIN_VARIABLE = "HYPEQUERY_CUSTOMER_DOMAIN";
export const HOSTED_CUSTOMER_DOMAIN = "hypequery.app";

const DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const DOMAIN =
  /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;

export type CustomerDomain = {
  /** Lowercased, without a port. */
  readonly hostname: string;
  /** Set when the origin isn't on the scheme's default port. */
  readonly port: string | null;
  readonly protocol: "https:" | "http:";
};

function isLocal(hostname: string) {
  return hostname === "localhost" || hostname.endsWith(".localhost");
}

/** Parses the variable's value; null when it isn't a domain with an optional port. */
export function parseCustomerDomain(value: string): CustomerDomain | null {
  const match = /^([^:/\s]+)(?::([0-9]{1,5}))?$/.exec(value.trim().toLowerCase());
  if (!match) return null;
  const hostname = match[1]!;
  if (!DOMAIN.test(hostname)) return null;
  const protocol = isLocal(hostname) ? "http:" : "https:";
  const port = match[2] ?? null;
  if (port !== null && (Number(port) < 1 || Number(port) > 65_535)) return null;
  const defaultPort = protocol === "https:" ? "443" : "80";
  return { hostname, port: port === defaultPort ? null : port, protocol };
}

const HOSTED: CustomerDomain = {
  hostname: HOSTED_CUSTOMER_DOMAIN,
  port: null,
  protocol: "https:",
};

/** The domain this deployment serves customers from. */
export function customerDomain(environment: Environment = process.env): CustomerDomain {
  const configured = environment[CUSTOMER_DOMAIN_VARIABLE]?.trim();
  if (!configured) return HOSTED;
  // An unusable value was refused at boot; serve nothing under it rather than guess.
  return parseCustomerDomain(configured) ?? HOSTED;
}

/**
 * Whether projects are served from our hosted deployment's domain, whose
 * response headers are fixed when the app is built (`security-headers.mjs`).
 */
export function servesHostedCustomerDomain(environment: Environment = process.env): boolean {
  return customerDomain(environment).hostname === HOSTED_CUSTOMER_DOMAIN;
}

/** As shown after a project's slug: `hypequery.app`, `customers.example.com:8443`. */
export function customerDomainLabel(environment: Environment = process.env): string {
  const domain = customerDomain(environment);
  return domain.port ? `${domain.hostname}:${domain.port}` : domain.hostname;
}

function splitHost(host: string): { hostname: string; port: string | null } | null {
  const match = /^([^:]+)(?::([0-9]{1,5}))?$/.exec(host.toLowerCase());
  return match ? { hostname: match[1]!, port: match[2] ?? null } : null;
}

/** Whether a `Host` is the customer domain or anything under it, whatever the port. */
export function isCustomerDomainHost(
  host: string | null,
  environment: Environment = process.env,
): boolean {
  const parts = host ? splitHost(host.replace(/\.$/, "")) : null;
  if (!parts) return false;
  const { hostname } = customerDomain(environment);
  return parts.hostname === hostname || parts.hostname.endsWith(`.${hostname}`);
}

/** Accept exactly one DNS label under the customer domain, on its port. */
export function endpointSlugFromHost(
  host: string | null,
  environment: Environment = process.env,
): string | null {
  if (!host || host.endsWith(".")) return null;
  const parts = splitHost(host);
  if (!parts) return null;
  const domain = customerDomain(environment);
  if (parts.port !== domain.port) return null;
  const suffix = `.${domain.hostname}`;
  if (!parts.hostname.endsWith(suffix)) return null;
  const slug = parts.hostname.slice(0, -suffix.length);
  return DNS_LABEL.test(slug) ? slug : null;
}

export function customerEndpointOrigin(
  endpointSlug: string,
  environment: Environment = process.env,
): string {
  if (!DNS_LABEL.test(endpointSlug)) throw new Error("Invalid customer endpoint slug.");
  const domain = customerDomain(environment);
  return `${domain.protocol}//${endpointSlug}.${domain.hostname}${domain.port ? `:${domain.port}` : ""}`;
}

/**
 * What is wrong with the customer domain, for the boot check. `appUrl` is the
 * app's own origin (`BETTER_AUTH_URL`): it must not sit on or under the
 * customer domain, or the app would be served as a project and the two
 * origins would stop being separate.
 */
export function customerDomainProblems(
  environment: Environment,
  options: { readonly appUrl: string; readonly hosted: boolean; readonly production: boolean },
): string[] {
  const configured = environment[CUSTOMER_DOMAIN_VARIABLE]?.trim();
  if (!configured) {
    return options.production && !options.hosted
      ? [
          `${CUSTOMER_DOMAIN_VARIABLE} is required: the domain projects are served under, as {slug}.<domain>.`,
        ]
      : [];
  }
  if (options.hosted) {
    return [
      `${CUSTOMER_DOMAIN_VARIABLE} is for self-hosted instances: unset it or HYPEQUERY_CLOUD_REGION.`,
    ];
  }
  const domain = parseCustomerDomain(configured);
  if (!domain) {
    return [
      `${CUSTOMER_DOMAIN_VARIABLE} must be a domain, with an optional port and no scheme, such as customers.example.com.`,
    ];
  }
  const problems: string[] = [];
  if (options.production && domain.protocol !== "https:") {
    // A localhost domain is for trying the stack on one machine.
    const appIsLocal = (() => {
      try {
        return isLocal(new URL(options.appUrl).hostname);
      } catch {
        return false;
      }
    })();
    if (!appIsLocal) {
      problems.push(`${CUSTOMER_DOMAIN_VARIABLE} must not be a localhost domain in production.`);
    }
  }
  try {
    const appHost = new URL(options.appUrl).hostname.toLowerCase();
    if (appHost === domain.hostname || appHost.endsWith(`.${domain.hostname}`)) {
      problems.push(
        `${CUSTOMER_DOMAIN_VARIABLE} must not contain the app's own host (${appHost}): projects and the app are separate origins.`,
      );
    }
  } catch {
    // BETTER_AUTH_URL's own error is reported by its check.
  }
  return problems;
}
