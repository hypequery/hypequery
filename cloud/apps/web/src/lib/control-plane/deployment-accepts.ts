import { CLOUD_SEMANTIC_INVOCATION_VERSIONS } from "@hypequery-app/execution-contract";

/**
 * What the app accepts and runs, advertised in live deployment state
 * (RFC 0030) so a CLI refuses a deploy before uploading it rather than after.
 * Intake checks the submission against the same lists, so the two can't
 * drift: contract 3 is listed because intake, storage and the executor read
 * it, and the invocation versions are exactly what the executor sends.
 */
export const CLOUD_DEPLOYMENT_ACCEPTS = Object.freeze({
  deploymentContract: Object.freeze([2, 3] as const),
  semanticInvocation: CLOUD_SEMANTIC_INVOCATION_VERSIONS,
  bundle: Object.freeze([1, 2] as const),
});
