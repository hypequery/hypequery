import type { AnyContract } from "@/lib/contracts";
import type { EmbedPermissionSetDatasets, EmbedStoredPermissionDatasets } from "./types";

const EVERY_FIELD = Object.freeze({ dimensions: "*", measures: "*" } as const);

/**
 * A stored permission set's datasets as every surface reads them:
 * listed datasets as they are, and `"*"` as every dataset the live release
 * publishes, with every field. That includes datasets with no endpoint of
 * their own, which are only reachable as relationship targets, so joins work
 * as they do for the Admin. Nothing published means nothing visible.
 */
export function expandPermissionDatasets(
  stored: EmbedStoredPermissionDatasets,
  deployment: AnyContract | undefined,
): EmbedPermissionSetDatasets {
  if (stored !== "*") return stored;
  return Object.freeze(
    Object.fromEntries(
      (deployment?.datasets ?? []).map((dataset) => [String(dataset.name), EVERY_FIELD]),
    ),
  );
}
