/// <reference types="node" />
// Server-only: exported as `@hypequery-app/execution-contract/network`, never
// from the package root, so the envelope types stay free of Node APIs.
import { BlockList, isIP } from "node:net";

/**
 * Addresses the app and the executor never connect to on a customer's behalf:
 * loopback, private, link-local (including cloud metadata and the ECS
 * credentials endpoint), carrier-grade NAT, documentation, multicast, and
 * reserved ranges.
 *
 * Shared by the app's connection test and the executor, which must enforce the
 * same list. The executor checks it for every socket it opens, so a hostname
 * that passed the connection test and later resolves to a private address is
 * still refused.
 */
const blockedAddresses = new BlockList();

[
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  // Deprecated 6to4 relay anycast.
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
].forEach(([address, prefix]) => {
  blockedAddresses.addSubnet(address as string, prefix as number, "ipv4");
});

[
  ["::", 128],
  ["::1", 128],
  // Deprecated IPv4-compatible (::a.b.c.d) and NAT64 (64:ff9b::a.b.c.d)
  // addresses embed an IPv4 address the checks above would refuse.
  ["::", 96],
  ["64:ff9b::", 96],
  // IPv6 transition forms that also embed an IPv4 address, possibly a private
  // or metadata one (2002:a9fe:a9fe::1 is 169.254.169.254 over 6to4): SIIT
  // (::ffff:0:a.b.c.d), local-use NAT64, 6to4 and Teredo. None is a
  // legitimate database address.
  ["::ffff:0:0:0", 96],
  ["64:ff9b:1::", 48],
  ["2002::", 16],
  ["2001::", 32],
  // Discard-only, and deprecated site-local.
  ["100::", 64],
  ["fec0::", 10],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
  ["2001:db8::", 32],
].forEach(([address, prefix]) => {
  blockedAddresses.addSubnet(address as string, prefix as number, "ipv6");
});

export function isBlockedNetworkAddress(address: string) {
  const mappedIpv4 = address.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i)?.[1];
  if (mappedIpv4) {
    return blockedAddresses.check(mappedIpv4, "ipv4");
  }

  const family = isIP(address);
  if (family === 4) return blockedAddresses.check(address, "ipv4");
  if (family === 6) return blockedAddresses.check(address, "ipv6");
  return true;
}

// --- a self-hosted instance's private ClickHouse (decision 0034 §7) ---------

export const CLICKHOUSE_ALLOWED_HOSTS = "HYPEQUERY_CLICKHOUSE_ALLOWED_HOSTS";
export const CLICKHOUSE_ALLOWED_IP_RANGES = "HYPEQUERY_CLICKHOUSE_ALLOWED_IP_RANGES";

const MAX_ALLOWLIST_ENTRIES = 64;
const HOSTNAME =
  /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;

/**
 * Addresses no allowlist opens: unspecified, link-local (which carries most
 * clouds' instance metadata and the ECS credentials endpoint), Alibaba Cloud's
 * metadata address (inside carrier-grade NAT, so listing 100.64.0.0/10 would
 * otherwise open it), the IPv6 metadata address on AWS, multicast and
 * reserved ranges. An operator who
 * lists `0.0.0.0/0` still cannot point the executor at its own credentials.
 */
const neverAllowed = new BlockList();
[
  ["0.0.0.0", 8],
  ["100.100.100.200", 32],
  ["169.254.0.0", 16],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
].forEach(([address, prefix]) =>
  neverAllowed.addSubnet(address as string, prefix as number, "ipv4"),
);
[
  ["::", 128],
  ["fe80::", 10],
  ["ff00::", 8],
  ["fd00:ec2::254", 128],
].forEach(([address, prefix]) =>
  neverAllowed.addSubnet(address as string, prefix as number, "ipv6"),
);

type Family = "ipv4" | "ipv6";

/** An address in the form the block lists check, with IPv4-mapped IPv6 unwrapped. */
function normalizedAddress(address: string): { address: string; family: Family } | null {
  const mappedIpv4 = address.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i)?.[1];
  if (mappedIpv4) return isIP(mappedIpv4) === 4 ? { address: mappedIpv4, family: "ipv4" } : null;
  const family = isIP(address);
  if (family === 4) return { address, family: "ipv4" };
  if (family === 6) return { address, family: "ipv6" };
  return null;
}

/**
 * IPv4 embedded in an IPv6 address (`::a.b.c.d`, SIIT, NAT64, 6to4, Teredo):
 * the embedded address is the real destination, possibly a metadata one
 * (`2002:a9fe:a9fe::1` is 169.254.169.254 over 6to4), so neither a listed
 * host nor a listed range may open it.
 */
const embedsIpv4 = new BlockList();
embedsIpv4.addSubnet("::", 96, "ipv6");
embedsIpv4.addSubnet("::ffff:0:0:0", 96, "ipv6");
embedsIpv4.addSubnet("64:ff9b::", 96, "ipv6");
embedsIpv4.addSubnet("64:ff9b:1::", 48, "ipv6");
embedsIpv4.addSubnet("2002::", 16, "ipv6");
embedsIpv4.addSubnet("2001::", 32, "ipv6");
/** `::1` sits inside `::/96` and is plain loopback, which an operator may list. */
const ipv6Loopback = new BlockList();
ipv6Loopback.addAddress("::1", "ipv6");

export function isNeverAllowedNetworkAddress(address: string): boolean {
  const normalized = normalizedAddress(address);
  if (!normalized) return true;
  if (
    normalized.family === "ipv6" &&
    embedsIpv4.check(normalized.address, "ipv6") &&
    !ipv6Loopback.check(normalized.address, "ipv6")
  ) {
    return true;
  }
  return neverAllowed.check(normalized.address, normalized.family);
}

export interface ClickHouseNetworkPolicy {
  /**
   * Whether a socket may be opened to `address`, reached under `hostname`
   * (the host as the connection names it; an IP literal for a bare address).
   */
  permits(hostname: string, address: string): boolean;
  /** Whether the operator has opened anything beyond public addresses. */
  readonly opensPrivateAddresses: boolean;
}

/** Public addresses only: our hosted deployment, and any instance with no allowlist. */
export const PUBLIC_ONLY_NETWORK_POLICY: ClickHouseNetworkPolicy = Object.freeze({
  permits: (_hostname: string, address: string) => !isBlockedNetworkAddress(address),
  opensPrivateAddresses: false,
});

function entries(value: string | undefined, variable: string): string[] {
  const list = (value ?? "")
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
  if (list.length > MAX_ALLOWLIST_ENTRIES) {
    throw new Error(`${variable} holds at most ${MAX_ALLOWLIST_ENTRIES} entries.`);
  }
  return list;
}

function comparableHostname(hostname: string): string {
  return hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "");
}

/**
 * The operator's allowlists (decision 0034 §7):
 *
 * - `HYPEQUERY_CLICKHOUSE_ALLOWED_HOSTS`: hostnames, comma-separated. A
 *   connection naming one may resolve to a private address.
 * - `HYPEQUERY_CLICKHOUSE_ALLOWED_IP_RANGES`: addresses or CIDR ranges,
 *   comma-separated. Any connection may land on an address inside one.
 *
 * Neither opens a never-allowed address. Both are refused on our hosted
 * deployment, where a customer's hostname must never reach our own network.
 * The web tier's connection test and the executor build the policy from the
 * same variables with this function, so they can't disagree.
 */
export function clickHouseNetworkPolicy(
  environment: Readonly<Record<string, string | undefined>>,
): ClickHouseNetworkPolicy {
  const hosts = entries(environment[CLICKHOUSE_ALLOWED_HOSTS], CLICKHOUSE_ALLOWED_HOSTS);
  const ranges = entries(environment[CLICKHOUSE_ALLOWED_IP_RANGES], CLICKHOUSE_ALLOWED_IP_RANGES);
  if (hosts.length === 0 && ranges.length === 0) return PUBLIC_ONLY_NETWORK_POLICY;
  if (environment.HYPEQUERY_CLOUD_REGION?.trim()) {
    throw new Error(
      `${CLICKHOUSE_ALLOWED_HOSTS} and ${CLICKHOUSE_ALLOWED_IP_RANGES} are for self-hosted instances: unset them or HYPEQUERY_CLOUD_REGION.`,
    );
  }

  const allowedHosts = new Set<string>();
  for (const host of hosts) {
    const name = comparableHostname(host);
    if (!HOSTNAME.test(name) && isIP(name) === 0) {
      throw new Error(`${CLICKHOUSE_ALLOWED_HOSTS} must list hostnames, without a scheme or port.`);
    }
    allowedHosts.add(name);
  }

  const allowedRanges = new BlockList();
  for (const range of ranges) {
    const [address = "", prefix, ...rest] = range.split("/");
    const family = isIP(address);
    const bits = prefix === undefined ? (family === 4 ? 32 : 128) : Number(prefix);
    if (
      rest.length > 0 ||
      family === 0 ||
      (prefix !== undefined && !/^[0-9]{1,3}$/.test(prefix)) ||
      bits > (family === 4 ? 32 : 128)
    ) {
      throw new Error(
        `${CLICKHOUSE_ALLOWED_IP_RANGES} must list addresses or CIDR ranges, such as 10.0.0.0/8.`,
      );
    }
    allowedRanges.addSubnet(address, bits, family === 4 ? "ipv4" : "ipv6");
  }

  return Object.freeze({
    permits(hostname: string, address: string) {
      if (isNeverAllowedNetworkAddress(address)) return false;
      if (!isBlockedNetworkAddress(address)) return true;
      if (allowedHosts.has(comparableHostname(hostname))) return true;
      const normalized = normalizedAddress(address);
      return normalized !== null && allowedRanges.check(normalized.address, normalized.family);
    },
    opensPrivateAddresses: true,
  });
}
