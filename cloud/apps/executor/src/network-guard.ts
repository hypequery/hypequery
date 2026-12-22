import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { Agent as HttpAgent } from "node:http";
import { Agent as HttpsAgent } from "node:https";
import { isIP, type LookupFunction } from "node:net";
import {
  PUBLIC_ONLY_NETWORK_POLICY,
  type ClickHouseNetworkPolicy,
} from "@hypequery-app/execution-contract/network";

/**
 * Refuses to open a socket to a customer ClickHouse host that resolves to a
 * private, loopback, link-local, or otherwise reserved address.
 *
 * The app's connection test checks the address once, when the connection is
 * saved. A customer's DNS can change after that, and the executor runs inside a
 * VPC next to the ECS credentials endpoint and other internal services, so the
 * check is repeated for every socket it opens. That also defeats DNS
 * rebinding, because the check and the connection use the same resolution.
 * Security groups cannot do this: they do not filter link-local addresses.
 *
 * A self-hosted instance's operator may list private hosts and ranges
 * (decision 0034 §7); the policy carries them. Link-local and metadata
 * addresses stay refused under every policy.
 */
export class BlockedAddressError extends Error {
  readonly code = "HQ_EXEC_CLICKHOUSE_ADDRESS_BLOCKED";
  constructor() {
    super("The ClickHouse host resolves to an address the executor may not connect to.");
    this.name = "BlockedAddressError";
  }
}

export type AddressResolver = (
  hostname: string,
  callback: (error: Error | null, addresses: readonly LookupAddress[]) => void,
) => void;

const systemResolver: AddressResolver = (hostname, callback) =>
  dnsLookup(hostname, { all: true, verbatim: true }, (error, addresses) =>
    callback(error, addresses ?? []),
  );

/**
 * A `net` lookup that resolves every address and refuses if any is blocked.
 * Any, not all: a record set mixing public and private addresses would
 * otherwise let the connection land on the private one.
 */
export function guardedLookup(
  resolve: AddressResolver = systemResolver,
  policy: ClickHouseNetworkPolicy = PUBLIC_ONLY_NETWORK_POLICY,
): LookupFunction {
  return (hostname, options, callback) => {
    resolve(hostname, (error, addresses) => {
      if (error) return callback(error, "", 0);
      if (
        addresses.length === 0 ||
        addresses.some(({ address }) => !policy.permits(hostname, address))
      ) {
        return callback(new BlockedAddressError(), "", 0);
      }
      const wanted = options.family === 4 || options.family === 6 ? options.family : undefined;
      const usable = wanted ? addresses.filter(({ family }) => family === wanted) : addresses;
      if (usable.length === 0) return callback(new BlockedAddressError(), "", 0);
      if (options.all)
        return (callback as (e: null, a: LookupAddress[]) => void)(null, [...usable]);
      return callback(null, usable[0]!.address, usable[0]!.family);
    });
  };
}

/**
 * An agent for one ClickHouse pool that only connects to permitted addresses.
 *
 * An IP-literal host never reaches `lookup`, so it is checked here instead.
 * The agent also carries the pool's socket cap, because the client ignores
 * `max_open_connections` when given its own agent.
 */
export function createGuardedAgent(
  host: string,
  maxSockets: number,
  resolve?: AddressResolver,
  policy: ClickHouseNetworkPolicy = PUBLIC_ONLY_NETWORK_POLICY,
): HttpAgent | HttpsAgent {
  const url = new URL(host);
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(hostname) && !policy.permits(hostname, hostname)) throw new BlockedAddressError();
  const options = { keepAlive: true, maxSockets, lookup: guardedLookup(resolve, policy) };
  return url.protocol === "https:" ? new HttpsAgent(options) : new HttpAgent(options);
}
