import { contractError } from "./errors.js";

export const CLOUD_EXECUTOR_CAPABILITIES_KIND = "hypequery-cloud-executor-capabilities";
export const CLOUD_EXECUTOR_CAPABILITIES_VERSION = 1;
export const CLOUD_EXECUTOR_CAPABILITIES_PATH = "/v1/capabilities";

/**
 * An optional query feature the executor may or may not run.
 *
 * The web app deploys on every push and the executor is promoted by hand, so
 * production can run an executor older than the web. The web asks the executor
 * which of these it runs and offers only those, so a user never sees a field
 * that the running data plane would refuse.
 *
 * Closed: a feature is added here with the executor code that runs it.
 */
export type CloudExecutorFeature = "relationship-measures";

/**
 * The features this build runs.
 *
 * - `relationship-measures`: a `relationship.measure` (RFC 0015) in a dataset
 *   query, run by `@hypequery/deployment` 0.16 and later. Proved by "runs a
 *   relationship measure at invocation 2" in `apps/executor/src/execution.test.ts`.
 */
export const CLOUD_EXECUTOR_FEATURES: readonly CloudExecutorFeature[] = Object.freeze([
  "relationship-measures",
]);

const KNOWN_FEATURES: ReadonlySet<string> = new Set(CLOUD_EXECUTOR_FEATURES);

export interface CloudExecutorCapabilities {
  readonly kind: typeof CLOUD_EXECUTOR_CAPABILITIES_KIND;
  readonly version: typeof CLOUD_EXECUTOR_CAPABILITIES_VERSION;
  readonly features: readonly CloudExecutorFeature[];
}

/** The record an executor answers `GET /v1/capabilities` with. */
export function cloudExecutorCapabilities(
  features: readonly CloudExecutorFeature[] = CLOUD_EXECUTOR_FEATURES,
): CloudExecutorCapabilities {
  return Object.freeze({
    kind: CLOUD_EXECUTOR_CAPABILITIES_KIND,
    version: CLOUD_EXECUTOR_CAPABILITIES_VERSION,
    features: Object.freeze([...features]),
  });
}

/**
 * Validates an executor's capabilities record.
 *
 * Features this build doesn't know are dropped rather than refused, so a newer
 * executor never breaks an older web. Other fields are ignored for the same
 * reason.
 */
export function validateCloudExecutorCapabilities(input: unknown): CloudExecutorCapabilities {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    contractError("HQ_EXEC_ENVELOPE_INVALID", "$", "expected an object");
  }
  const record = input as Record<string, unknown>;
  if (record.kind !== CLOUD_EXECUTOR_CAPABILITIES_KIND) {
    contractError("HQ_EXEC_ENVELOPE_INVALID", "kind", "is not an executor capabilities record");
  }
  if (record.version !== CLOUD_EXECUTOR_CAPABILITIES_VERSION) {
    contractError("HQ_EXEC_ENVELOPE_INVALID", "version", "is not a supported version");
  }
  if (!Array.isArray(record.features)) {
    contractError("HQ_EXEC_ENVELOPE_INVALID", "features", "expected an array");
  }
  const features = [
    ...new Set(
      record.features.filter(
        (feature): feature is CloudExecutorFeature =>
          typeof feature === "string" && KNOWN_FEATURES.has(feature),
      ),
    ),
  ];
  return cloudExecutorCapabilities(features);
}
