import type { AnyContract } from "@/lib/contracts";
import { cloudClientContract } from "./live-client-contract";

/** Releases kept; a gateway instance serves few at once (live plus drafts). */
const MAX_RELEASES = 64;
const byRelease = new Map<string, ReadonlyMap<string, string> | null>();

/**
 * Each dataset's `schemaHash` in a release's client contract, built once per
 * release identity. Null when the release can't be exported as a client
 * contract, so no generated client can be pinned to it.
 */
export function liveSchemaHashes(
  releaseIdentity: string,
  deployment: AnyContract,
): ReadonlyMap<string, string> | null {
  if (byRelease.has(releaseIdentity)) return byRelease.get(releaseIdentity)!;
  let hashes: ReadonlyMap<string, string> | null;
  try {
    hashes = new Map(
      cloudClientContract(deployment).contract.endpoints.map((endpoint) => [
        String(endpoint.dataset),
        endpoint.schemaHash,
      ]),
    );
  } catch {
    hashes = null;
  }
  if (byRelease.size >= MAX_RELEASES) byRelease.delete(byRelease.keys().next().value!);
  byRelease.set(releaseIdentity, hashes);
  return hashes;
}

/**
 * The hash a generated client's `X-Hypequery-Client-Schema` is checked
 * against: the dataset's, or null when the release exports without it (its
 * endpoint is gone, so a client pinned to it is out of date). Undefined when
 * the release can't be exported at all: that is the app's failure, not the
 * client's, so the request isn't refused as a changed schema (the gateway
 * still validates the query itself).
 */
export function liveSchemaHashFor(
  releaseIdentity: string,
  deployment: AnyContract,
  dataset: string,
): string | null | undefined {
  const hashes = liveSchemaHashes(releaseIdentity, deployment);
  return hashes ? (hashes.get(dataset) ?? null) : undefined;
}
